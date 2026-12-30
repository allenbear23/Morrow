import { Hono, type Context } from 'hono';
import { getTaipeiNowParts } from '../../../shared/dates.ts';
import {
  ALLOWED_SLIDE_EXTENSIONS,
  AdminUpdateSubmissionRequestSchema,
  ClassroomDeskOverviewResponseSchema,
  ClassroomDeskSubmissionsResponseSchema,
  ClassroomDeskUnlockRequestSchema,
  ClassroomDeskUnlockResponseSchema,
  ClassroomKeyListResponseSchema,
  CreateClassroomKeyRequestSchema,
  CreateClassroomKeyResponseSchema,
  CreatePresentationRequestSchema,
  LinkQuickSlideRequestSchema,
  LinkSlideSubmissionRequestSchema,
  PresentationListResponseSchema,
  PresentationSingleResponseSchema,
  PresentationStorageResponseSchema,
  PresentationSubmissionListResponseSchema,
  PresentationSubmissionSingleResponseSchema,
  QuickSlideAdminListResponseSchema,
  QuickSlideListResponseSchema,
  QuickSlideSingleResponseSchema,
  SLIDE_MAX_FILE_BYTES,
  SLIDE_TOTAL_STORAGE_LIMIT_BYTES,
  UpdatePresentationRequestSchema,
  UpdateQuickSlideRequestSchema,
  type AllowedSlideExtension,
  type ClassroomDeskAccessInfo,
  type PresentationSession,
  type PresentationSubmission,
  type QuickSlide,
} from '../../../shared/contracts.ts';
import {
  base64ToUint8Array,
  clearAllQuickSlideFiles,
  clearPresentationFiles,
  createClassroomAccessKey,
  createPresentation,
  createQuickSlide,
  deletePresentation,
  deletePresentationSubmission,
  deleteQuickSlide,
  findActiveClassroomAccessKeyByHash,
  getClassroomAccessKeyById,
  getPresentationById,
  getPresentationStorageStats,
  getQuickSlideById,
  getQuickSlideWithChunkCount,
  getSubmissionById,
  getSubmissionWithChunkCount,
  listClassroomAccessKeys,
  listPresentations,
  listPresentationSubmissions,
  listQuickSlides,
  readQuickSlideChunksRange,
  readSubmissionChunksRange,
  revokeClassroomAccessKey,
  SlideStorageQuotaExceededError,
  touchClassroomAccessKeyLastUsed,
  updatePresentation,
  updateQuickSlide,
  updateSubmissionByAdmin,
  upsertPresentationSubmission,
} from '../db/presentations.ts';
import {
  buildClassroomDeskCookieHeader,
  createRateLimiter,
  extractClassroomDeskCookie,
  generateClassroomKeyCode,
  hashClassroomKeyCode,
  isCrossSiteCookieMutation,
  normalizeClassroomKeyCode,
  requireAdmin,
  requireAuth,
  signClassroomDeskToken,
  verifyClassroomDeskToken,
  type AppEnv,
} from '../security.ts';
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
  if (base.length <= 140) return base;
  const dot = base.lastIndexOf('.');
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot);
    if (ext.length <= 20) {
      const stem = base.slice(0, 140 - ext.length);
      return `${stem || 'slides'}${ext}`;
    }
  }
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

function buildQuickSlideDownloadName(slide: QuickSlide): string {
  const origName = sanitizeFileName(slide.fileName || 'slides.pptx');
  const ext = getAllowedExtension(origName) ?? '.pptx';
  const origStem = origName.slice(0, origName.length - ext.length).trim();

  const parts: string[] = [];
  if (slide.seatNumber) {
    parts.push(`${String(slide.seatNumber).padStart(2, '0')}號`);
  }
  if (slide.displayName.trim()) {
    parts.push(slide.displayName.trim());
  }
  if (slide.title.trim()) {
    parts.push(slide.title.trim());
  } else if (origStem) {
    parts.push(origStem);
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

function buildChunkedFileResponse(opts: {
  fileMime: string;
  fileSize: number;
  downloadName: string;
  inlineRequested: boolean;
  totalChunks: number;
  readRange: (start: number, end: number) => Promise<Array<{ chunkIndex: number; data: string }>>;
}): Response {
  const isPdf = opts.fileMime === 'application/pdf';
  const disposition: 'inline' | 'attachment' =
    opts.inlineRequested && isPdf ? 'inline' : 'attachment';

  let nextChunk = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (nextChunk >= opts.totalChunks) {
        controller.close();
        return;
      }
      try {
        const end = Math.min(nextChunk + CHUNKS_PER_STREAM_QUERY, opts.totalChunks);
        const expectedCount = end - nextChunk;
        const rows = await opts.readRange(nextChunk, end);
        if (rows.length !== expectedCount) {
          controller.error(new Error('Slide file chunks missing or cleared during download'));
          return;
        }
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i]!;
          if (row.chunkIndex !== nextChunk + i) {
            controller.error(new Error('Slide file chunk sequence corrupted'));
            return;
          }
          controller.enqueue(base64ToUint8Array(row.data));
        }
        nextChunk = end;
        if (nextChunk >= opts.totalChunks) {
          controller.close();
        }
      } catch (err) {
        controller.error(err);
      }
    },
  });

  const headers = new Headers({
    'Content-Type': opts.fileMime || 'application/octet-stream',
    'Content-Length': String(opts.fileSize),
    'Content-Disposition': buildContentDisposition(disposition, opts.downloadName),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
  });

  if (disposition === 'inline' && isPdf) {
    headers.set(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'self'; frame-ancestors 'self'"
    );
  } else {
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  }

  return new Response(stream, { status: 200, headers });
}

type ClassroomDeskAuthResult =
  | { ok: true; access: ClassroomDeskAccessInfo }
  | { ok: false; response: Response };

async function resolveClassroomDeskAccess(
  c: Context<AppEnv>
): Promise<ClassroomDeskAuthResult> {
  const user = c.get('user');
  if (user?.isAdmin) {
    return {
      ok: true,
      access: {
        mode: 'admin',
        label: user.displayName || '管理員',
        keyHint: '',
        expiresAt: null,
      },
    };
  }

  const cookieToken = extractClassroomDeskCookie(c);
  if (cookieToken) {
    if (isCrossSiteCookieMutation(c)) {
      c.header('Cache-Control', 'no-store');
      return {
        ok: false,
        response: c.json(
          { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
          403
        ),
      };
    }

    const verified = await verifyClassroomDeskToken(c.env, cookieToken);
    if (verified) {
      const key = await getClassroomAccessKeyById(c.env, verified.keyId);
      if (key && key.isActive) {
        return {
          ok: true,
          access: {
            mode: 'key',
            label: key.label || '班級電腦限時金鑰',
            keyHint: key.keyHint,
            expiresAt: key.expiresAt,
          },
        };
      }
    }

    // Clear stale/revoked/expired classroom desk cookie.
    c.header('Set-Cookie', buildClassroomDeskCookieHeader(null));
  }

  c.header('Cache-Control', 'no-store');
  return {
    ok: false,
    response: c.json(
      {
        success: false,
        error: '請先輸入有效的班級電腦限時金鑰',
        code: 'CLASSROOM_DESK_UNAUTHORIZED',
      },
      401
    ),
  };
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
    keyStrategy: 'user-or-ip',
  });

  const uploadLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    message: '上傳簡報過於頻繁，請稍後再試',
    keyStrategy: 'user-or-ip',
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
        existingSubmissionId: presentation.mySubmission?.id ?? null,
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

    const fileSize = file.size;
    if (fileSize <= 0) {
      return c.json({ success: false, error: '檔案內容為空，請確認後再上傳', code: 'EMPTY_FILE' }, 400);
    }

    if (fileSize > SLIDE_MAX_FILE_BYTES) {
      return c.json(
        {
          success: false,
          error: `單檔上限為 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB；若簡報較大請壓縮圖片或改貼 Canva / Google 簡報連結`,
          code: 'FILE_TOO_LARGE',
        },
        413
      );
    }

    // Read only the leading magic bytes instead of buffering the entire multi-MB file in heap.
    const headBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (!hasMagicSignature(headBytes, ext)) {
      return c.json(
        {
          success: false,
          error: `檔案內容與 ${ext} 格式不符，請確認檔案未損毀且非其他類型檔案改名`,
          code: 'INVALID_FILE_SIGNATURE',
        },
        400
      );
    }

    // Check D1 total storage budget (reusing presentation.mySubmission already fetched above).
    const stats = await getPresentationStorageStats(c.env);
    const existingMine = presentation.mySubmission;
    const previousBytes =
      existingMine && existingMine.hasFile ? existingMine.fileSize : 0;
    const projectedBytes = stats.usedBytes - previousBytes + fileSize;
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

    let saved: PresentationSubmission;
    try {
      saved = await upsertPresentationSubmission(c.env, {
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
        fileBlob: file,
        existingSubmissionId: existingMine?.id ?? null,
        maxTotalStorageBytes: SLIDE_TOTAL_STORAGE_LIMIT_BYTES,
      });
    } catch (err) {
      if (err instanceof SlideStorageQuotaExceededError) {
        return c.json(
          {
            success: false,
            error: err.message,
            code: err.code,
          },
          507
        );
      }
      throw err;
    }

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
      const presentation = await getPresentationById(c.env, id);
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
    const [presentation, found] = await Promise.all([
      getPresentationById(c.env, id),
      getSubmissionWithChunkCount(c.env, id, subId),
    ]);
    if (!presentation || !found) {
      return c.json({ success: false, error: '找不到該簡報檔案', code: 'NOT_FOUND' }, 404);
    }
    const { submission, chunkCount: totalChunks } = found;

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

    if (totalChunks <= 0) {
      return c.json({ success: false, error: '找不到簡報檔案內容', code: 'FILE_NOT_AVAILABLE' }, 404);
    }

    const downloadName =
      c.req.query('raw') === '1'
        ? sanitizeFileName(submission.fileName)
        : buildClassroomDownloadName(presentation, submission);

    return buildChunkedFileResponse({
      fileMime: submission.fileMime,
      fileSize: submission.fileSize,
      downloadName,
      inlineRequested: c.req.query('inline') === '1',
      totalChunks,
      readRange: (start, end) => readSubmissionChunksRange(c.env, subId, start, end),
    });
  });

  // -------------------------------------------------------------------------
  // Quick Slides (Unassigned Direct Uploads — ordered by upload time ASC)
  // -------------------------------------------------------------------------

  router.get('/api/quick-slides', requireAuth, async (c) => {
    c.header('Cache-Control', 'no-store');
    const user = c.get('user')!;
    const data = await listQuickSlides(c.env, user.userId);
    return c.json(QuickSlideListResponseSchema.parse({ success: true, data }));
  });

  router.get('/api/quick-slides/all', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const [slides, storage] = await Promise.all([
      listQuickSlides(c.env),
      getPresentationStorageStats(c.env),
    ]);
    return c.json(QuickSlideAdminListResponseSchema.parse({ success: true, data: { slides, storage } }));
  });

  router.post('/api/quick-slides', uploadLimiter, requireAuth, async (c) => {
    const user = c.get('user')!;
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();

    if (contentType.includes('application/json')) {
      const parsed = await parseJsonBody(c, LinkQuickSlideRequestSchema);
      if (!parsed.ok) return parsed.response;

      const saved = await createQuickSlide(c.env, {
        userId: user.userId,
        displayName: user.displayName,
        seatNumber: user.seatNumber,
        title: parsed.data.title,
        note: parsed.data.note,
        submissionType: 'link',
        linkUrl: parsed.data.linkUrl,
        fileName: '',
        fileMime: '',
        fileBytes: null,
      });
      return c.json(QuickSlideSingleResponseSchema.parse({ success: true, data: saved }), 201);
    }

    if (!contentType.includes('multipart/form-data')) {
      return c.json(
        {
          success: false,
          error: '請以檔案表單（multipart/form-data）或 JSON 連結格式上傳簡報',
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
    const note = readField('note', 500);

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

    const fileSize = file.size;
    if (fileSize <= 0) {
      return c.json({ success: false, error: '檔案內容為空，請確認後再上傳', code: 'EMPTY_FILE' }, 400);
    }

    if (fileSize > SLIDE_MAX_FILE_BYTES) {
      return c.json(
        {
          success: false,
          error: `單檔上限為 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB；若簡報較大請壓縮圖片或改貼 Canva / Google 簡報連結`,
          code: 'FILE_TOO_LARGE',
        },
        413
      );
    }

    // Read only the leading magic bytes instead of buffering the entire multi-MB file in heap.
    const headBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (!hasMagicSignature(headBytes, ext)) {
      return c.json(
        {
          success: false,
          error: `檔案內容與 ${ext} 格式不符，請確認檔案未損毀且非其他類型檔案改名`,
          code: 'INVALID_FILE_SIGNATURE',
        },
        400
      );
    }

    // Per-user quick-slide quota for non-admins so one student cannot exhaust class storage.
    const QUICK_SLIDE_MAX_FILES_PER_USER = 5;
    const QUICK_SLIDE_MAX_BYTES_PER_USER = 50 * 1024 * 1024;
    if (!user.isAdmin) {
      const mySlides = await listQuickSlides(c.env, user.userId);
      let activeCount = 0;
      let activeBytes = 0;
      for (const s of mySlides) {
        if (s.submissionType === 'file' && s.hasFile) {
          activeCount += 1;
          activeBytes += s.fileSize;
        }
      }
      if (activeCount >= QUICK_SLIDE_MAX_FILES_PER_USER) {
        return c.json(
          {
            success: false,
            error: `每人最多同時保留 ${QUICK_SLIDE_MAX_FILES_PER_USER} 份快速上傳簡報檔案，請先刪除舊檔案或改貼雲端簡報連結`,
            code: 'USER_QUOTA_EXCEEDED',
          },
          400
        );
      }
      if (activeBytes + fileSize > QUICK_SLIDE_MAX_BYTES_PER_USER) {
        return c.json(
          {
            success: false,
            error: `個人快速上傳簡報總容量上限為 ${Math.round(QUICK_SLIDE_MAX_BYTES_PER_USER / (1024 * 1024))} MB，請先刪除舊檔案或改貼雲端簡報連結`,
            code: 'USER_QUOTA_EXCEEDED',
          },
          400
        );
      }
    }

    const stats = await getPresentationStorageStats(c.env);
    if (stats.usedBytes + fileSize > SLIDE_TOTAL_STORAGE_LIMIT_BYTES) {
      return c.json(
        {
          success: false,
          error: '班級資料庫簡報儲存空間已滿，請通知管理員清理舊簡報檔案，或改貼雲端簡報連結',
          code: 'STORAGE_QUOTA_EXCEEDED',
        },
        507
      );
    }

    const saved = await createQuickSlide(c.env, {
      userId: user.userId,
      displayName: user.displayName,
      seatNumber: user.seatNumber,
      title,
      note,
      submissionType: 'file',
      linkUrl: '',
      fileName: cleanName,
      fileMime: CANONICAL_SLIDE_MIMES[ext],
      fileBlob: file,
    });

    // Re-check total storage after insert to close concurrent upload races past the global cap.
    const postStats = await getPresentationStorageStats(c.env);
    if (postStats.usedBytes > SLIDE_TOTAL_STORAGE_LIMIT_BYTES) {
      await deleteQuickSlide(c.env, saved.id).catch(() => undefined);
      return c.json(
        {
          success: false,
          error: '班級資料庫簡報儲存空間已滿，請通知管理員清理舊簡報檔案，或改貼雲端簡報連結',
          code: 'STORAGE_QUOTA_EXCEEDED',
        },
        507
      );
    }

    return c.json(QuickSlideSingleResponseSchema.parse({ success: true, data: saved }), 201);
  });

  router.post('/api/quick-slides/clear-files', writeLimiter, requireAdmin, async (c) => {
    const result = await clearAllQuickSlideFiles(c.env);
    const storage = await getPresentationStorageStats(c.env);
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'clear_quick_slide_files',
      target: 'quick_slides',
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

  router.patch('/api/quick-slides/:id', writeLimiter, requireAdmin, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的簡報 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const parsed = await parseJsonBody(c, UpdateQuickSlideRequestSchema);
    if (!parsed.ok) return parsed.response;

    const updated = await updateQuickSlide(c.env, id, parsed.data);
    if (!updated) {
      return c.json({ success: false, error: '找不到該筆簡報', code: 'NOT_FOUND' }, 404);
    }
    return c.json(QuickSlideSingleResponseSchema.parse({ success: true, data: updated }));
  });

  router.delete('/api/quick-slides/:id', writeLimiter, requireAuth, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的簡報 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const user = c.get('user')!;
    const slide = await getQuickSlideById(c.env, id);
    if (!slide) {
      return c.json({ success: false, error: '找不到該筆簡報', code: 'NOT_FOUND' }, 404);
    }
    if (!user.isAdmin && slide.userId !== user.userId) {
      return c.json({ success: false, error: '只能刪除自己上傳的簡報', code: 'FORBIDDEN' }, 403);
    }

    await deleteQuickSlide(c.env, id);
    if (user.isAdmin && slide.userId !== user.userId) {
      await recordAuditLog(c.env, {
        actorUserId: user.userId,
        action: 'admin_delete_quick_slide',
        target: String(id),
        detail: { ownerUserId: slide.userId },
      });
    }
    return c.json({ success: true, deleted: true });
  });

  router.get('/api/quick-slides/:id/file', requireAuth, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的簡報 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const user = c.get('user')!;
    const found = await getQuickSlideWithChunkCount(c.env, id);
    if (!found) {
      return c.json({ success: false, error: '找不到該簡報檔案', code: 'NOT_FOUND' }, 404);
    }
    const { slide, chunkCount: totalChunks } = found;
    if (!user.isAdmin && slide.userId !== user.userId) {
      return c.json({ success: false, error: '沒有權限下載他人的簡報檔案', code: 'FORBIDDEN' }, 403);
    }
    if (slide.submissionType !== 'file' || !slide.hasFile) {
      return c.json(
        {
          success: false,
          error: slide.fileCleared
            ? '此簡報檔案已被管理員清理以釋放資料庫空間'
            : '此筆紀錄沒有附帶簡報檔案',
          code: 'FILE_NOT_AVAILABLE',
        },
        404
      );
    }
    if (totalChunks <= 0) {
      return c.json({ success: false, error: '找不到簡報檔案內容', code: 'FILE_NOT_AVAILABLE' }, 404);
    }
    const downloadName =
      c.req.query('raw') === '1'
        ? sanitizeFileName(slide.fileName)
        : buildQuickSlideDownloadName(slide);

    return buildChunkedFileResponse({
      fileMime: slide.fileMime,
      fileSize: slide.fileSize,
      downloadName,
      inlineRequested: c.req.query('inline') === '1',
      totalChunks,
      readRange: (start, end) => readQuickSlideChunksRange(c.env, id, start, end),
    });
  });

  // -------------------------------------------------------------------------
  // Classroom Desk Time-Limited Keys (Admin Management)
  // -------------------------------------------------------------------------

  router.get('/api/presentations/classroom-keys', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const data = await listClassroomAccessKeys(c.env, 20);
    return c.json(ClassroomKeyListResponseSchema.parse({ success: true, data }));
  });

  router.post('/api/presentations/classroom-keys', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, CreateClassroomKeyRequestSchema);
    if (!parsed.ok) return parsed.response;

    const actor = c.get('user')!;
    const { raw, formatted, hint } = generateClassroomKeyCode();
    const keyHash = await hashClassroomKeyCode(c.env, raw);
    const expiresAt = Date.now() + parsed.data.ttlMinutes * 60_000;

    const key = await createClassroomAccessKey(c.env, {
      keyHash,
      keyHint: hint,
      label: parsed.data.label,
      createdByUserId: actor.userId,
      expiresAt,
    });

    await recordAuditLog(c.env, {
      actorUserId: actor.userId,
      action: 'create_classroom_key',
      target: String(key.id),
      detail: {
        label: key.label,
        keyHint: key.keyHint,
        ttlMinutes: parsed.data.ttlMinutes,
        expiresAt,
      },
    });

    c.header('Cache-Control', 'no-store');
    return c.json(
      CreateClassroomKeyResponseSchema.parse({
        success: true,
        data: { key, code: formatted },
      }),
      201
    );
  });

  router.delete('/api/presentations/classroom-keys/:keyId', writeLimiter, requireAdmin, async (c) => {
    const keyId = parsePositiveIntParam(c.req.param('keyId'));
    if (!keyId) {
      return c.json({ success: false, error: '無效的金鑰 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const revoked = await revokeClassroomAccessKey(c.env, keyId);
    if (!revoked) {
      return c.json({ success: false, error: '找不到該限時金鑰', code: 'NOT_FOUND' }, 404);
    }

    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'revoke_classroom_key',
      target: String(keyId),
    });

    return c.json({ success: true, revoked: true });
  });

  // -------------------------------------------------------------------------
  // Classroom Desk Endpoints (Passkey-gated simple presenter console)
  // -------------------------------------------------------------------------

  const deskUnlockLimiter = createRateLimiter({
    windowMs: 5 * 60_000,
    maxRequests: 10,
    message: '金鑰嘗試次數過多，請 5 分鐘後再試',
  });

  router.post('/api/classroom-desk/unlock', deskUnlockLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCrossSiteCookieMutation(c)) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }

    const parsed = await parseJsonBody(c, ClassroomDeskUnlockRequestSchema);
    if (!parsed.ok) return parsed.response;

    const normalized = normalizeClassroomKeyCode(parsed.data.code);
    if (normalized.length < 4) {
      return c.json(
        { success: false, error: '限時金鑰無效或已過期', code: 'INVALID_CLASSROOM_KEY' },
        401
      );
    }

    const keyHash = await hashClassroomKeyCode(c.env, normalized);
    const activeKey = await findActiveClassroomAccessKeyByHash(c.env, keyHash, Date.now());
    if (!activeKey) {
      return c.json(
        { success: false, error: '限時金鑰無效、已過期或已停用', code: 'INVALID_CLASSROOM_KEY' },
        401
      );
    }

    const token = await signClassroomDeskToken(c.env, activeKey.id, activeKey.expiresAt);
    await touchClassroomAccessKeyLastUsed(c.env, activeKey.id, Date.now()).catch(() => undefined);
    c.header('Set-Cookie', buildClassroomDeskCookieHeader(token, activeKey.expiresAt));

    return c.json(
      ClassroomDeskUnlockResponseSchema.parse({
        success: true,
        data: {
          mode: 'key',
          label: activeKey.label || '班級電腦限時金鑰',
          keyHint: activeKey.keyHint,
          expiresAt: activeKey.expiresAt,
        },
      })
    );
  });

  router.post('/api/classroom-desk/lock', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCrossSiteCookieMutation(c)) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }
    c.header('Set-Cookie', buildClassroomDeskCookieHeader(null));
    return c.json({ success: true });
  });

  router.get('/api/classroom-desk/overview', async (c) => {
    c.header('Cache-Control', 'no-store');
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    const [quickSlides, presentations] = await Promise.all([
      listQuickSlides(c.env),
      listPresentations(c.env, ''),
    ]);

    return c.json(
      ClassroomDeskOverviewResponseSchema.parse({
        success: true,
        data: {
          access: auth.access,
          quickSlides,
          presentations,
        },
      })
    );
  });

  router.post('/api/classroom-desk/presentations', writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCrossSiteCookieMutation(c)) {
      return c.json({ success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' }, 403);
    }
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    let rawBody: Record<string, unknown> = {};
    try {
      const parsedJson = (await c.req.json()) as unknown;
      if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        rawBody = parsedJson as Record<string, unknown>;
      }
    } catch {
      // Optional body — defaults to today's date upload zone title
    }

    const todayKey = getTaipeiNowParts().dateKey;
    const rawTitle = typeof rawBody.title === 'string' ? rawBody.title.trim().slice(0, 80) : '';
    const rawSubject = typeof rawBody.subject === 'string' ? rawBody.subject.trim().slice(0, 40) : '';
    const title = rawTitle || `${todayKey.slice(5).replace('-', '/')} 簡報上傳區`;

    const actorId =
      auth.access.mode === 'admin'
        ? (c.get('user')?.userId ?? 'admin')
        : `desk:${auth.access.keyHint || auth.access.label || 'key'}`;
    const created = await createPresentation(
      c.env,
      {
        title,
        subject: rawSubject,
        description: '',
        mode: 'individual',
        presentationDate: todayKey,
        allowLate: true,
        status: 'open',
      },
      actorId
    );

    await recordAuditLog(c.env, {
      actorUserId: actorId,
      action: 'create_presentation_desk',
      target: String(created.id),
      detail: { mode: auth.access.mode, title: created.title },
    });

    return c.json({ success: true, data: created }, 201);
  });

  router.get('/api/classroom-desk/presentations/:id/submissions', async (c) => {
    c.header('Cache-Control', 'no-store');
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的報告 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const presentation = await getPresentationById(c.env, id);
    if (!presentation) {
      return c.json({ success: false, error: '找不到該報告場次', code: 'NOT_FOUND' }, 404);
    }

    const submissions = await listPresentationSubmissions(c.env, id);
    return c.json(
      ClassroomDeskSubmissionsResponseSchema.parse({
        success: true,
        data: { presentation, submissions },
      })
    );
  });

  router.patch('/api/classroom-desk/quick-slides/:id', writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的簡報 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const parsed = await parseJsonBody(c, UpdateQuickSlideRequestSchema);
    if (!parsed.ok) return parsed.response;

    // Classroom desk keys can only mark presented status (least privilege).
    const updated = await updateQuickSlide(c.env, id, {
      presented: parsed.data.presented,
    });
    if (!updated) {
      return c.json({ success: false, error: '找不到該筆簡報', code: 'NOT_FOUND' }, 404);
    }
    return c.json(QuickSlideSingleResponseSchema.parse({ success: true, data: updated }));
  });

  router.patch('/api/classroom-desk/presentations/:id/submissions/:subId', writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntParam(c.req.param('id'));
    const subId = parsePositiveIntParam(c.req.param('subId'));
    if (!id || !subId) {
      return c.json({ success: false, error: '無效的參數 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const parsed = await parseJsonBody(c, AdminUpdateSubmissionRequestSchema);
    if (!parsed.ok) return parsed.response;

    const updated = await updateSubmissionByAdmin(c.env, id, subId, {
      presented: parsed.data.presented,
    });
    if (!updated) {
      return c.json({ success: false, error: '找不到該簡報繳交紀錄', code: 'NOT_FOUND' }, 404);
    }
    return c.json(PresentationSubmissionSingleResponseSchema.parse({ success: true, data: updated }));
  });

  router.get('/api/classroom-desk/quick-slides/:id/file', async (c) => {
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的簡報 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const found = await getQuickSlideWithChunkCount(c.env, id);
    if (!found) {
      return c.json({ success: false, error: '找不到該簡報檔案', code: 'NOT_FOUND' }, 404);
    }
    const { slide, chunkCount: totalChunks } = found;
    if (slide.submissionType !== 'file' || !slide.hasFile) {
      return c.json(
        {
          success: false,
          error: slide.fileCleared
            ? '此簡報檔案已被管理員清理以釋放資料庫空間'
            : '此筆紀錄沒有附帶簡報檔案',
          code: 'FILE_NOT_AVAILABLE',
        },
        404
      );
    }

    if (totalChunks <= 0) {
      return c.json({ success: false, error: '找不到簡報檔案內容', code: 'FILE_NOT_AVAILABLE' }, 404);
    }

    const downloadName =
      c.req.query('raw') === '1'
        ? sanitizeFileName(slide.fileName)
        : buildQuickSlideDownloadName(slide);

    return buildChunkedFileResponse({
      fileMime: slide.fileMime,
      fileSize: slide.fileSize,
      downloadName,
      inlineRequested: c.req.query('inline') === '1',
      totalChunks,
      readRange: (start, end) => readQuickSlideChunksRange(c.env, id, start, end),
    });
  });

  router.get('/api/classroom-desk/presentations/:id/submissions/:subId/file', async (c) => {
    const auth = await resolveClassroomDeskAccess(c);
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntParam(c.req.param('id'));
    const subId = parsePositiveIntParam(c.req.param('subId'));
    if (!id || !subId) {
      return c.json({ success: false, error: '無效的參數 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const [presentation, found] = await Promise.all([
      getPresentationById(c.env, id),
      getSubmissionWithChunkCount(c.env, id, subId),
    ]);
    if (!presentation || !found) {
      return c.json({ success: false, error: '找不到該簡報檔案', code: 'NOT_FOUND' }, 404);
    }
    const { submission, chunkCount: totalChunks } = found;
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

    if (totalChunks <= 0) {
      return c.json({ success: false, error: '找不到簡報檔案內容', code: 'FILE_NOT_AVAILABLE' }, 404);
    }

    const downloadName =
      c.req.query('raw') === '1'
        ? sanitizeFileName(submission.fileName)
        : buildClassroomDownloadName(presentation, submission);

    return buildChunkedFileResponse({
      fileMime: submission.fileMime,
      fileSize: submission.fileSize,
      downloadName,
      inlineRequested: c.req.query('inline') === '1',
      totalChunks,
      readRange: (start, end) => readSubmissionChunksRange(c.env, subId, start, end),
    });
  });

  return router;
}
