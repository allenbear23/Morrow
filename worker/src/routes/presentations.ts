import { Hono } from 'hono';
import {
  ALLOWED_SLIDE_EXTENSIONS,
  AdminUpdateSubmissionRequestSchema,
  CreatePresentationRequestSchema,
  LinkSlideSubmissionRequestSchema,
  PresentationListResponseSchema,
  PresentationSingleResponseSchema,
  PresentationStorageResponseSchema,
  PresentationSubmissionListResponseSchema,
  PresentationSubmissionSingleResponseSchema,
  SLIDE_MAX_FILE_BYTES,
  SLIDE_TOTAL_STORAGE_LIMIT_BYTES,
  UpdatePresentationRequestSchema,
  type AllowedSlideExtension,
  type PresentationSession,
  type PresentationSubmission,
} from '../../../shared/contracts.ts';
import {
  base64ToUint8Array,
  clearPresentationFiles,
  createPresentation,
  deletePresentation,
  deletePresentationSubmission,
  getPresentationById,
  getPresentationStorageStats,
  getSubmissionById,
  getSubmissionByUser,
  getSubmissionChunkCount,
  listPresentations,
  listPresentationSubmissions,
  readSubmissionChunksRange,
  updatePresentation,
  updateSubmissionByAdmin,
  upsertPresentationSubmission,
} from '../db/presentations.ts';
import { createRateLimiter, requireAdmin, requireAuth, type AppEnv } from '../security.ts';
import { recordAuditLog } from '../services/auditLog.ts';
import { parseJsonBody } from './validate.ts';

const CANONICAL_SLIDE_MIMES: Readonly<Record<AllowedSlideExtension, string>> = {
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.key': 'application/vnd.apple.keynote',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
};

const CHUNKS_PER_STREAM_QUERY = 4;

function parsePositiveIntParam(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function sanitizeFileName(raw: string): string {
  const base = raw
    .replace(/^.*[\\/]/, '')
    .replace(/[\r\n\0"<>|:*?\\/]+/g, '_')
    .trim();
  if (!base) return 'slides.pptx';
  return base.slice(0, 140);
}

function getAllowedExtension(fileName: string): AllowedSlideExtension | null {
  const lower = fileName.toLowerCase();
  for (const ext of ALLOWED_SLIDE_EXTENSIONS) {
    if (lower.endsWith(ext)) return ext;
  }
  return null;
}

function hasMagicSignature(bytes: Uint8Array, ext: AllowedSlideExtension): boolean {
  if (bytes.byteLength < 4) return false;
  if (ext === '.pdf') {
    // %PDF-
    return (
      bytes.byteLength >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }
  if (ext === '.pptx' || ext === '.odp' || ext === '.key') {
    // ZIP container (PK\x03\x04 or PK\x05\x06)
    return (
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
    );
  }
  if (ext === '.ppt') {
    // OLE2 Compound Document (D0 CF 11 E0 A1 B1 1A E1)
    return (
      bytes.byteLength >= 8 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 &&
      bytes[5] === 0xb1 &&
      bytes[6] === 0x1a &&
      bytes[7] === 0xe1
    );
  }
  return false;
}

function buildClassroomDownloadName(
  presentation: PresentationSession,
  submission: PresentationSubmission
): string {
  const origName = sanitizeFileName(submission.fileName || 'slides.pptx');
  const ext = getAllowedExtension(origName) ?? '.pptx';
  const origStem = origName.slice(0, origName.length - ext.length).trim();

  const parts: string[] = [];
  if (presentation.mode === 'group') {
    if (submission.groupLabel.trim()) {
      parts.push(submission.groupLabel.trim());
    } else if (submission.seatNumber) {
      parts.push(`${String(submission.seatNumber).padStart(2, '0')}號`);
    }
    if (submission.title.trim()) {
      parts.push(submission.title.trim());
    } else if (origStem) {
      parts.push(origStem);
    }
  } else {
    if (submission.seatNumber) {
      parts.push(`${String(submission.seatNumber).padStart(2, '0')}號`);
    }
    if (submission.displayName.trim()) {
      parts.push(submission.displayName.trim());
    }
    if (submission.title.trim()) {
      parts.push(submission.title.trim());
    } else if (origStem) {
      parts.push(origStem);
    }
  }

  const joined = parts
    .join('_')
    .replace(/[\r\n\0"<>|:*?\\/]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 120);

  return `${joined || origStem || 'slides'}${ext}`;
}

function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const safeAscii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${safeAscii || 'slides'}"; filename*=UTF-8''${encoded}`;
}

function isSubmissionDeadlineBlocked(presentation: PresentationSession, isAdmin: boolean): string | null {
  if (isAdmin) return null;
  if (presentation.status !== 'open') {
    return '這場報告目前已經關閉繳交，無法再上傳或修改。';
  }
  if (!presentation.allowLate && presentation.dueAt) {
    const dueMs = Date.parse(presentation.dueAt);
    if (!Number.isNaN(dueMs) && Date.now() > dueMs) {
      return '已超過這場報告的截止時間，且未開放遲交。';
    }
  }
  return null;
}

export function createPresentationRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 40,
    message: '簡報操作過於頻繁，請稍後再試',
  });

  const uploadLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    message: '上傳簡報過於頻繁，請稍後再試',
  });

  // -------------------------------------------------------------------------
  // D1 Storage Stats (Admin only)
  // -------------------------------------------------------------------------

  router.get('/api/presentations/storage', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const data = await getPresentationStorageStats(c.env);
    return c.json(PresentationStorageResponseSchema.parse({ success: true, data }));
  });

  // -------------------------------------------------------------------------
  // List & Manage Presentations
  // -------------------------------------------------------------------------

  router.get('/api/presentations', requireAuth, async (c) => {
    c.header('Cache-Control', 'no-store');
    const user = c.get('user')!;
    const data = await listPresentations(c.env, user.userId);
    return c.json(PresentationListResponseSchema.parse({ success: true, data }));
  });

  router.post('/api/presentations', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, CreatePresentationRequestSchema);
    if (!parsed.ok) return parsed.response;

    const actor = c.get('user')!;
    const created = await createPresentation(c.env, parsed.data, actor.userId);
    await recordAuditLog(c.env, {
      actorUserId: actor.userId,
      action: 'create_presentation',
      target: String(created.id),
      detail: { title: created.title, mode: created.mode, status: created.status },
    });
    return c.json(PresentationSingleResponseSchema.parse({ success: true, data: created }), 201);
  });

  router.put('/api/presentations/:id', writeLimiter, requireAdmin, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的報告 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const parsed = await parseJsonBody(c, UpdatePresentationRequestSchema);
    if (!parsed.ok) return parsed.response;

    const actor = c.get('user')!;
    const updated = await updatePresentation(c.env, id, parsed.data, actor.userId);
    if (!updated) {
      return c.json({ success: false, error: '找不到該報告場次', code: 'NOT_FOUND' }, 404);
    }
    await recordAuditLog(c.env, {
      actorUserId: actor.userId,
      action: 'update_presentation',
      target: String(id),
      detail: { fields: Object.keys(parsed.data), status: updated.status },
    });
    return c.json(PresentationSingleResponseSchema.parse({ success: true, data: updated }));
  });

  router.delete('/api/presentations/:id', writeLimiter, requireAdmin, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的報告 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const deleted = await deletePresentation(c.env, id);
    if (!deleted) {
      return c.json({ success: false, error: '找不到該報告場次', code: 'NOT_FOUND' }, 404);
    }
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'delete_presentation',
      target: String(id),
    });
    return c.json({ success: true, deleted: true });
  });

  router.post('/api/presentations/:id/clear-files', writeLimiter, requireAdmin, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的報告 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const presentation = await getPresentationById(c.env, id);
    if (!presentation) {
      return c.json({ success: false, error: '找不到該報告場次', code: 'NOT_FOUND' }, 404);
    }

    const result = await clearPresentationFiles(c.env, id);
    const storage = await getPresentationStorageStats(c.env);
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'clear_presentation_files',
      target: String(id),
      detail: result,
    });
    return c.json({
      success: true,
      data: {
        clearedCount: result.clearedCount,
        freedBytes: result.freedBytes,
        storage,
      },
    });
  });

  // -------------------------------------------------------------------------
  // Submissions List (Admin) & Submit / Overwrite (Student or Admin)
  // -------------------------------------------------------------------------

  router.get('/api/presentations/:id/submissions', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的報告 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const actor = c.get('user')!;
    const presentation = await getPresentationById(c.env, id, actor.userId);
    if (!presentation) {
      return c.json({ success: false, error: '找不到該報告場次', code: 'NOT_FOUND' }, 404);
    }

    const [submissions, storage] = await Promise.all([
      listPresentationSubmissions(c.env, id),
      getPresentationStorageStats(c.env),
    ]);

    return c.json(
      PresentationSubmissionListResponseSchema.parse({
        success: true,
        data: { presentation, submissions, storage },
      })
    );
  });

  router.post('/api/presentations/:id/submissions', uploadLimiter, requireAuth, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的報告 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const user = c.get('user')!;
    const presentation = await getPresentationById(c.env, id, user.userId);
    if (!presentation) {
      return c.json({ success: false, error: '找不到該報告場次', code: 'NOT_FOUND' }, 404);
    }

    const blockedReason = isSubmissionDeadlineBlocked(presentation, user.isAdmin);
    if (blockedReason) {
      return c.json({ success: false, error: blockedReason, code: 'SUBMISSION_CLOSED' }, 403);
    }

    const contentType = (c.req.header('content-type') ?? '').toLowerCase();

    // Path A: JSON link submission
    if (contentType.includes('application/json')) {
      const parsed = await parseJsonBody(c, LinkSlideSubmissionRequestSchema);
      if (!parsed.ok) return parsed.response;

      if (presentation.mode === 'group' && !parsed.data.groupLabel.trim()) {
        return c.json(
          { success: false, error: '分組報告請填寫組別名稱（例如：第 1 組）', code: 'VALIDATION_ERROR' },
          400
        );
      }

      const saved = await upsertPresentationSubmission(c.env, {
        presentationId: id,
        userId: user.userId,
        displayName: user.displayName,
        seatNumber: user.seatNumber,
        groupLabel: parsed.data.groupLabel,
        membersText: parsed.data.membersText,
        title: parsed.data.title,
        note: parsed.data.note,
        submissionType: 'link',
        linkUrl: parsed.data.linkUrl,
        fileName: '',
        fileMime: '',
        fileBytes: null,
      });

      return c.json(PresentationSubmissionSingleResponseSchema.parse({ success: true, data: saved }));
    }

    // Path B: multipart/form-data file upload
    if (!contentType.includes('multipart/form-data')) {
      return c.json(
        {
          success: false,
          error: '請以檔案表單（multipart/form-data）或 JSON 連結格式繳交簡報',
          code: 'UNSUPPORTED_MEDIA_TYPE',
        },
        415
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json(
        { success: false, error: '無法解析上傳的表單資料，請重新選擇檔案再試', code: 'INVALID_FORM' },
        400
      );
    }

    const readField = (name: string, maxLen: number): string => {
      const val = formData.get(name);
      return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
    };

    const title = readField('title', 120);
    const groupLabel = readField('groupLabel', 40);
    const membersText = readField('membersText', 200);
    const note = readField('note', 500);

    if (presentation.mode === 'group' && !groupLabel) {
      return c.json(
        { success: false, error: '分組報告請填寫組別名稱（例如：第 1 組）', code: 'VALIDATION_ERROR' },
        400
      );
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      return c.json({ success: false, error: '請選擇要上傳的簡報檔案', code: 'MISSING_FILE' }, 400);
    }

    const file = fileEntry as File;
    const cleanName = sanitizeFileName(file.name || 'slides.pptx');
    const ext = getAllowedExtension(cleanName);
    if (!ext) {
      return c.json(
        {
          success: false,
          error: `僅支援 ${ALLOWED_SLIDE_EXTENSIONS.join('、')} 格式的簡報檔案`,
          code: 'INVALID_FILE_TYPE',
        },
        400
      );
    }

    if (file.size <= 0) {
      return c.json({ success: false, error: '檔案內容為空，請確認後再上傳', code: 'EMPTY_FILE' }, 400);
    }

    if (file.size > SLIDE_MAX_FILE_BYTES) {
      return c.json(
        {
          success: false,
          error: `單檔上限為 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB；若簡報較大請壓縮圖片或改貼 Canva / Google 簡報連結`,
          code: 'FILE_TOO_LARGE',
        },
        413
      );
    }

    const rawBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(rawBuffer);
    if (bytes.byteLength === 0 || bytes.byteLength > SLIDE_MAX_FILE_BYTES) {
      return c.json(
        {
          success: false,
          error: `檔案大小超過 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB 上限`,
          code: 'FILE_TOO_LARGE',
        },
        413
      );
    }

    if (!hasMagicSignature(bytes, ext)) {
      return c.json(
        {
          success: false,
          error: `檔案內容與 ${ext} 格式不符，請確認檔案未損毀且非其他類型檔案改名`,
          code: 'INVALID_FILE_SIGNATURE',
        },
        400
      );
    }

    // Check D1 total storage budget (subtracting the user's existing file size if overwriting).
    const [stats, existingMine] = await Promise.all([
      getPresentationStorageStats(c.env),
      getSubmissionByUser(c.env, id, user.userId),
    ]);
    const previousBytes =
      existingMine && existingMine.hasFile ? existingMine.fileSize : 0;
    const projectedBytes = stats.usedBytes - previousBytes + bytes.byteLength;
    if (projectedBytes > SLIDE_TOTAL_STORAGE_LIMIT_BYTES) {
      return c.json(
        {
          success: false,
          error: '班級資料庫簡報儲存空間已滿，請通知管理員清理已結束的舊簡報檔案，或先改貼雲端簡報連結',
          code: 'STORAGE_QUOTA_EXCEEDED',
        },
        507
      );
    }

    const saved = await upsertPresentationSubmission(c.env, {
      presentationId: id,
      userId: user.userId,
      displayName: user.displayName,
      seatNumber: user.seatNumber,
      groupLabel,
      membersText,
      title,
      note,
      submissionType: 'file',
      linkUrl: '',
      fileName: cleanName,
      fileMime: CANONICAL_SLIDE_MIMES[ext],
      fileBytes: bytes,
    });

    return c.json(PresentationSubmissionSingleResponseSchema.parse({ success: true, data: saved }));
  });

  // -------------------------------------------------------------------------
  // Update (Admin) / Delete (Owner or Admin) / Download or Preview File
  // -------------------------------------------------------------------------

  router.patch('/api/presentations/:id/submissions/:subId', writeLimiter, requireAdmin, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    const subId = parsePositiveIntParam(c.req.param('subId'));
    if (!id || !subId) {
      return c.json({ success: false, error: '無效的參數 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const parsed = await parseJsonBody(c, AdminUpdateSubmissionRequestSchema);
    if (!parsed.ok) return parsed.response;

    const updated = await updateSubmissionByAdmin(c.env, id, subId, parsed.data);
    if (!updated) {
      return c.json({ success: false, error: '找不到該簡報繳交紀錄', code: 'NOT_FOUND' }, 404);
    }
    return c.json(PresentationSubmissionSingleResponseSchema.parse({ success: true, data: updated }));
  });

  router.delete('/api/presentations/:id/submissions/:subId', writeLimiter, requireAuth, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    const subId = parsePositiveIntParam(c.req.param('subId'));
    if (!id || !subId) {
      return c.json({ success: false, error: '無效的參數 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const user = c.get('user')!;
    const submission = await getSubmissionById(c.env, id, subId);
    if (!submission) {
      return c.json({ success: false, error: '找不到該簡報繳交紀錄', code: 'NOT_FOUND' }, 404);
    }

    if (!user.isAdmin) {
      if (submission.userId !== user.userId) {
        return c.json({ success: false, error: '只能收回自己上傳的簡報', code: 'FORBIDDEN' }, 403);
      }
      const presentation = await getPresentationById(c.env, id, user.userId);
      if (presentation) {
        const blocked = isSubmissionDeadlineBlocked(presentation, false);
        if (blocked) {
          return c.json({ success: false, error: blocked, code: 'SUBMISSION_CLOSED' }, 403);
        }
      }
    }

    await deletePresentationSubmission(c.env, id, subId);
    if (user.isAdmin && submission.userId !== user.userId) {
      await recordAuditLog(c.env, {
        actorUserId: user.userId,
        action: 'admin_delete_submission',
        target: `${id}:${subId}`,
        detail: { ownerUserId: submission.userId },
      });
    }
    return c.json({ success: true, deleted: true });
  });

  router.get('/api/presentations/:id/submissions/:subId/file', requireAuth, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    const subId = parsePositiveIntParam(c.req.param('subId'));
    if (!id || !subId) {
      return c.json({ success: false, error: '無效的參數 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const user = c.get('user')!;
    const [presentation, submission] = await Promise.all([
      getPresentationById(c.env, id, user.userId),
      getSubmissionById(c.env, id, subId),
    ]);
    if (!presentation || !submission) {
      return c.json({ success: false, error: '找不到該簡報檔案', code: 'NOT_FOUND' }, 404);
    }

    // IDOR guard: only the uploader or an admin can download or preview the slide file.
    if (!user.isAdmin && submission.userId !== user.userId) {
      return c.json({ success: false, error: '沒有權限下載他人的簡報檔案', code: 'FORBIDDEN' }, 403);
    }

    if (submission.submissionType !== 'file' || !submission.hasFile) {
      return c.json(
        {
          success: false,
          error: submission.fileCleared
            ? '此簡報檔案已被管理員清理以釋放資料庫空間'
            : '此筆繳交紀錄沒有附帶簡報檔案',
          code: 'FILE_NOT_AVAILABLE',
        },
        404
      );
    }

    const totalChunks = await getSubmissionChunkCount(c.env, subId);
    if (totalChunks <= 0) {
      return c.json({ success: false, error: '找不到簡報檔案內容', code: 'FILE_NOT_AVAILABLE' }, 404);
    }

    const inlineRequested = c.req.query('inline') === '1';
    const isPdf = submission.fileMime === 'application/pdf';
    const disposition: 'inline' | 'attachment' = inlineRequested && isPdf ? 'inline' : 'attachment';
    const downloadName =
      c.req.query('raw') === '1'
        ? sanitizeFileName(submission.fileName)
        : buildClassroomDownloadName(presentation, submission);

    const env = c.env;
    let nextChunk = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (nextChunk >= totalChunks) {
          controller.close();
          return;
        }
        try {
          const end = Math.min(nextChunk + CHUNKS_PER_STREAM_QUERY, totalChunks);
          const rows = await readSubmissionChunksRange(env, subId, nextChunk, end);
          if (rows.length === 0) {
            controller.close();
            return;
          }
          for (const row of rows) {
            controller.enqueue(base64ToUint8Array(row.data));
          }
          nextChunk = end;
          if (nextChunk >= totalChunks) {
            controller.close();
          }
        } catch (err) {
          controller.error(err);
        }
      },
    });

    const headers = new Headers({
      'Content-Type': submission.fileMime || 'application/octet-stream',
      'Content-Length': String(submission.fileSize),
      'Content-Disposition': buildContentDisposition(disposition, downloadName),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
    });

    if (disposition === 'inline' && isPdf) {
      // Allow browser built-in PDF viewer while blocking active scripts.
      headers.set('Content-Security-Policy', "default-src 'self'; object-src 'self'; frame-ancestors 'self'");
    } else {
      headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    }

    return new Response(stream, { status: 200, headers });
  });

  return router;
}
