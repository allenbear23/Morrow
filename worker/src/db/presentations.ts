// Cloudflare D1 repository for presentation sessions, student slide submissions,
// and chunked base64 file storage (pure D1, zero R2 dependency).

import {
  SLIDE_CHUNK_BYTES,
  SLIDE_TOTAL_STORAGE_LIMIT_BYTES,
  type AdminUpdateSubmissionRequest,
  type ClassroomAccessKey,
  type CreatePresentationRequest,
  type PresentationMode,
  type PresentationSession,
  type PresentationStatus,
  type PresentationStorageStats,
  type PresentationSubmission,
  type QuickSlide,
  type SlideSubmissionType,
  type UpdatePresentationRequest,
  type UpdateQuickSlideRequest,
} from '../../../shared/contracts.ts';
import type { WorkerEnv } from '../env.ts';

interface RawPresentationRow {
  id: number;
  title: string;
  subject: string | null;
  description: string | null;
  mode: string;
  presentation_date: string | null;
  due_at: string | null;
  allow_late: number;
  status: string;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

interface RawSubmissionRow {
  id: number;
  presentation_id: number;
  user_id: string;
  display_name: string | null;
  seat_number: number | null;
  group_label: string | null;
  members_text: string | null;
  title: string | null;
  note: string | null;
  submission_type: string;
  link_url: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
  chunk_count: number | null;
  file_cleared: number | null;
  presented: number | null;
  presented_order: number | null;
  created_at: string;
  updated_at: string;
}

interface RawQuickSlideRow {
  id: number;
  user_id: string;
  display_name: string | null;
  seat_number: number | null;
  title: string | null;
  note: string | null;
  submission_type: string;
  link_url: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
  chunk_count: number | null;
  file_cleared: number | null;
  presented: number | null;
  created_at: string;
  updated_at: string;
}

interface RawClassroomAccessKeyRow {
  id: number;
  key_hash: string;
  key_hint: string | null;
  label: string | null;
  created_by_user_id: string | null;
  expires_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
  created_at: string;
}

interface RawAggregateRow {
  presentation_id: number;
  submission_count: number;
  presented_count: number;
  total_file_bytes: number;
}

interface RawStorageStatsRow {
  used_bytes: number | null;
  file_count: number | null;
  chunk_count: number | null;
}

const CHUNKS_PER_WRITE_BATCH = 4;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  // 16 KiB slices keep String.fromCharCode.apply well below V8's argument limit
  // while avoiding millions of per-byte string concatenations on multi-MB slides.
  const SLICE = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += SLICE) {
    const sub = bytes.subarray(i, Math.min(i + SLICE, bytes.length));
    parts.push(String.fromCharCode.apply(null, sub as unknown as number[]));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizeMode(raw: string): PresentationMode {
  return raw === 'group' ? 'group' : 'individual';
}

function normalizeStatus(raw: string): PresentationStatus {
  return raw === 'closed' ? 'closed' : 'open';
}

function normalizeSubmissionType(raw: string): SlideSubmissionType {
  return raw === 'link' ? 'link' : 'file';
}

function mapSubmissionRow(r: RawSubmissionRow): PresentationSubmission {
  const submissionType = normalizeSubmissionType(r.submission_type);
  const chunkCount = Number(r.chunk_count ?? 0);
  const fileSize = Number(r.file_size ?? 0);
  const fileCleared = Number(r.file_cleared ?? 0) === 1;
  return {
    id: Number(r.id),
    presentationId: Number(r.presentation_id),
    userId: r.user_id,
    displayName: r.display_name ?? '',
    seatNumber: r.seat_number === null || r.seat_number === undefined ? null : Number(r.seat_number),
    groupLabel: r.group_label ?? '',
    membersText: r.members_text ?? '',
    title: r.title ?? '',
    note: r.note ?? '',
    submissionType,
    linkUrl: r.link_url ?? '',
    fileName: r.file_name ?? '',
    fileMime: r.file_mime ?? '',
    fileSize,
    hasFile: submissionType === 'file' && chunkCount > 0 && !fileCleared,
    fileCleared,
    presented: Number(r.presented ?? 0) === 1,
    presentedOrder:
      r.presented_order === null || r.presented_order === undefined
        ? null
        : Number(r.presented_order),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapQuickSlideRow(r: RawQuickSlideRow): QuickSlide {
  const submissionType = normalizeSubmissionType(r.submission_type);
  const chunkCount = Number(r.chunk_count ?? 0);
  const fileSize = Number(r.file_size ?? 0);
  const fileCleared = Number(r.file_cleared ?? 0) === 1;
  return {
    id: Number(r.id),
    userId: r.user_id,
    displayName: r.display_name ?? '',
    seatNumber: r.seat_number === null || r.seat_number === undefined ? null : Number(r.seat_number),
    title: r.title ?? '',
    note: r.note ?? '',
    submissionType,
    linkUrl: r.link_url ?? '',
    fileName: r.file_name ?? '',
    fileMime: r.file_mime ?? '',
    fileSize,
    hasFile: submissionType === 'file' && chunkCount > 0 && !fileCleared,
    fileCleared,
    presented: Number(r.presented ?? 0) === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapClassroomKeyRow(r: RawClassroomAccessKeyRow, nowMs: number = Date.now()): ClassroomAccessKey {
  const expiresAt = Number(r.expires_at);
  const revokedAt = r.revoked_at === null || r.revoked_at === undefined ? null : Number(r.revoked_at);
  const lastUsedAt = r.last_used_at === null || r.last_used_at === undefined ? null : Number(r.last_used_at);
  return {
    id: Number(r.id),
    keyHint: r.key_hint ?? '',
    label: r.label ?? '',
    createdByUserId: r.created_by_user_id ?? '',
    expiresAt,
    revokedAt,
    lastUsedAt,
    createdAt: r.created_at,
    isActive: revokedAt === null && expiresAt > nowMs,
  };
}

function mapPresentationRow(
  r: RawPresentationRow,
  agg: RawAggregateRow | undefined,
  mySubmission: PresentationSubmission | null
): PresentationSession {
  return {
    id: Number(r.id),
    title: r.title,
    subject: r.subject ?? '',
    description: r.description ?? '',
    mode: normalizeMode(r.mode),
    presentationDate: r.presentation_date ?? null,
    dueAt: r.due_at ?? null,
    allowLate: Number(r.allow_late ?? 1) === 1,
    status: normalizeStatus(r.status),
    createdByUserId: r.created_by_user_id ?? '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    submissionCount: Number(agg?.submission_count ?? 0),
    presentedCount: Number(agg?.presented_count ?? 0),
    totalFileBytes: Number(agg?.total_file_bytes ?? 0),
    mySubmission,
  };
}

export async function getPresentationStorageStats(
  env: WorkerEnv
): Promise<PresentationStorageStats> {
  const [presRow, quickRow] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN file_size ELSE 0 END), 0) AS used_bytes,
         COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN 1 ELSE 0 END), 0) AS file_count,
         COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 THEN chunk_count ELSE 0 END), 0) AS chunk_count
       FROM presentation_submissions`
    ).first<RawStorageStatsRow>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN file_size ELSE 0 END), 0) AS used_bytes,
         COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN 1 ELSE 0 END), 0) AS file_count,
         COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 THEN chunk_count ELSE 0 END), 0) AS chunk_count
       FROM quick_slides`
    )
      .first<RawStorageStatsRow>()
      .catch(() => null),
  ]);

  return {
    usedBytes: Number(presRow?.used_bytes ?? 0) + Number(quickRow?.used_bytes ?? 0),
    limitBytes: SLIDE_TOTAL_STORAGE_LIMIT_BYTES,
    fileCount: Number(presRow?.file_count ?? 0) + Number(quickRow?.file_count ?? 0),
    chunkCount: Number(presRow?.chunk_count ?? 0) + Number(quickRow?.chunk_count ?? 0),
  };
}

export async function listPresentations(
  env: WorkerEnv,
  viewerUserId: string
): Promise<PresentationSession[]> {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `SELECT * FROM presentations
       ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END ASC,
                CASE WHEN presentation_date IS NULL THEN 1 ELSE 0 END ASC,
                presentation_date ASC,
                created_at DESC,
                id DESC`
    ),
    env.DB.prepare(
      `SELECT presentation_id,
              COUNT(*) AS submission_count,
              COALESCE(SUM(CASE WHEN presented = 1 THEN 1 ELSE 0 END), 0) AS presented_count,
              COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN file_size ELSE 0 END), 0) AS total_file_bytes
       FROM presentation_submissions
       GROUP BY presentation_id`
    ),
  ];
  if (viewerUserId) {
    stmts.push(
      env.DB.prepare(`SELECT * FROM presentation_submissions WHERE user_id = ?`).bind(viewerUserId)
    );
  }

  const [presRes, aggRes, mineRes] = await env.DB.batch<unknown>(stmts);

  const aggMap = new Map<number, RawAggregateRow>();
  for (const row of (aggRes?.results ?? []) as RawAggregateRow[]) {
    aggMap.set(Number(row.presentation_id), row);
  }
  const mineMap = new Map<number, PresentationSubmission>();
  for (const row of (mineRes?.results ?? []) as RawSubmissionRow[]) {
    mineMap.set(Number(row.presentation_id), mapSubmissionRow(row));
  }

  return ((presRes?.results ?? []) as RawPresentationRow[]).map((p) =>
    mapPresentationRow(p, aggMap.get(Number(p.id)), mineMap.get(Number(p.id)) ?? null)
  );
}

export async function getPresentationById(
  env: WorkerEnv,
  id: number,
  viewerUserId?: string
): Promise<PresentationSession | null> {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare('SELECT * FROM presentations WHERE id = ?').bind(id),
    env.DB.prepare(
      `SELECT presentation_id,
              COUNT(*) AS submission_count,
              COALESCE(SUM(CASE WHEN presented = 1 THEN 1 ELSE 0 END), 0) AS presented_count,
              COALESCE(SUM(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN file_size ELSE 0 END), 0) AS total_file_bytes
       FROM presentation_submissions
       WHERE presentation_id = ?
       GROUP BY presentation_id`
    ).bind(id),
  ];
  if (viewerUserId) {
    stmts.push(
      env.DB.prepare(
        'SELECT * FROM presentation_submissions WHERE presentation_id = ? AND user_id = ?'
      ).bind(id, viewerUserId)
    );
  }

  const [presRes, aggRes, mineRes] = await env.DB.batch<unknown>(stmts);
  const row = (presRes?.results?.[0] ?? null) as RawPresentationRow | null;
  if (!row) return null;

  const agg = (aggRes?.results?.[0] ?? undefined) as RawAggregateRow | undefined;
  const mineRow = (mineRes?.results?.[0] ?? null) as RawSubmissionRow | null;
  const mySubmission = mineRow ? mapSubmissionRow(mineRow) : null;

  return mapPresentationRow(row, agg, mySubmission);
}

export async function createPresentation(
  env: WorkerEnv,
  input: CreatePresentationRequest,
  createdByUserId: string
): Promise<PresentationSession> {
  const res = await env.DB.prepare(
    `INSERT INTO presentations
       (title, subject, description, mode, presentation_date, due_at, allow_late, status, created_by_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  )
    .bind(
      input.title,
      input.subject ?? '',
      input.description ?? '',
      input.mode ?? 'individual',
      input.presentationDate ?? null,
      input.dueAt ?? null,
      input.allowLate === false ? 0 : 1,
      input.status ?? 'open',
      createdByUserId
    )
    .run();

  const insertedId = Number(res.meta?.last_row_id ?? 0);
  const created = await getPresentationById(env, insertedId, createdByUserId);
  if (!created) {
    throw new Error('Failed to load created presentation');
  }
  return created;
}

export async function updatePresentation(
  env: WorkerEnv,
  id: number,
  input: UpdatePresentationRequest,
  viewerUserId?: string
): Promise<PresentationSession | null> {
  const existing = await env.DB.prepare('SELECT * FROM presentations WHERE id = ?')
    .bind(id)
    .first<RawPresentationRow>();
  if (!existing) return null;

  await env.DB.prepare(
    `UPDATE presentations
     SET title = ?,
         subject = ?,
         description = ?,
         mode = ?,
         presentation_date = ?,
         due_at = ?,
         allow_late = ?,
         status = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  )
    .bind(
      input.title !== undefined ? input.title : existing.title,
      input.subject !== undefined ? input.subject : (existing.subject ?? ''),
      input.description !== undefined ? input.description : (existing.description ?? ''),
      input.mode !== undefined ? input.mode : existing.mode,
      input.presentationDate !== undefined ? input.presentationDate : existing.presentation_date,
      input.dueAt !== undefined ? input.dueAt : existing.due_at,
      input.allowLate !== undefined ? (input.allowLate ? 1 : 0) : existing.allow_late,
      input.status !== undefined ? input.status : existing.status,
      id
    )
    .run();

  return getPresentationById(env, id, viewerUserId);
}

export async function deletePresentation(env: WorkerEnv, id: number): Promise<boolean> {
  const existing = await env.DB.prepare('SELECT id FROM presentations WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) return false;

  // Explicitly remove chunks & submissions before deleting the session so orphan rows
  // can never linger even if SQLite foreign_keys pragma is off.
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM presentation_file_chunks
       WHERE submission_id IN (SELECT id FROM presentation_submissions WHERE presentation_id = ?)`
    ).bind(id),
    env.DB.prepare('DELETE FROM presentation_submissions WHERE presentation_id = ?').bind(id),
    env.DB.prepare('DELETE FROM presentations WHERE id = ?').bind(id),
  ]);
  return true;
}

export async function clearPresentationFiles(
  env: WorkerEnv,
  presentationId: number
): Promise<{ clearedCount: number; freedBytes: number }> {
  const stats = await env.DB.prepare(
    `SELECT COUNT(*) AS file_count,
            COALESCE(SUM(file_size), 0) AS used_bytes
     FROM presentation_submissions
     WHERE presentation_id = ? AND submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0`
  )
    .bind(presentationId)
    .first<{ file_count: number; used_bytes: number }>();

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM presentation_file_chunks
       WHERE submission_id IN (SELECT id FROM presentation_submissions WHERE presentation_id = ?)`
    ).bind(presentationId),
    env.DB.prepare(
      `UPDATE presentation_submissions
       SET chunk_count = 0,
           file_cleared = CASE WHEN submission_type = 'file' THEN 1 ELSE file_cleared END,
           updated_at = CURRENT_TIMESTAMP
       WHERE presentation_id = ? AND submission_type = 'file'`
    ).bind(presentationId),
  ]);

  return {
    clearedCount: Number(stats?.file_count ?? 0),
    freedBytes: Number(stats?.used_bytes ?? 0),
  };
}

export async function listPresentationSubmissions(
  env: WorkerEnv,
  presentationId: number
): Promise<PresentationSubmission[]> {
  const res = await env.DB.prepare(
    `SELECT * FROM presentation_submissions
     WHERE presentation_id = ?
     ORDER BY CASE WHEN presented_order IS NULL THEN 1 ELSE 0 END ASC,
              presented_order ASC,
              CASE WHEN seat_number IS NULL THEN 1 ELSE 0 END ASC,
              seat_number ASC,
              created_at ASC,
              id ASC`
  )
    .bind(presentationId)
    .all<RawSubmissionRow>();

  return (res.results ?? []).map(mapSubmissionRow);
}

export async function getSubmissionWithChunkCount(
  env: WorkerEnv,
  presentationId: number,
  submissionId: number
): Promise<{ submission: PresentationSubmission; chunkCount: number } | null> {
  const row = await env.DB.prepare(
    'SELECT * FROM presentation_submissions WHERE id = ? AND presentation_id = ?'
  )
    .bind(submissionId, presentationId)
    .first<RawSubmissionRow>();
  if (!row) return null;
  return {
    submission: mapSubmissionRow(row),
    chunkCount: Number(row.chunk_count ?? 0),
  };
}

export async function getSubmissionById(
  env: WorkerEnv,
  presentationId: number,
  submissionId: number
): Promise<PresentationSubmission | null> {
  const found = await getSubmissionWithChunkCount(env, presentationId, submissionId);
  return found ? found.submission : null;
}

export async function getSubmissionByUser(
  env: WorkerEnv,
  presentationId: number,
  userId: string
): Promise<PresentationSubmission | null> {
  const row = await env.DB.prepare(
    'SELECT * FROM presentation_submissions WHERE presentation_id = ? AND user_id = ?'
  )
    .bind(presentationId, userId)
    .first<RawSubmissionRow>();
  return row ? mapSubmissionRow(row) : null;
}

export interface UpsertSubmissionParams {
  presentationId: number;
  userId: string;
  displayName: string;
  seatNumber: number | null;
  groupLabel: string;
  membersText: string;
  title: string;
  note: string;
  submissionType: SlideSubmissionType;
  linkUrl: string;
  fileName: string;
  fileMime: string;
  fileBytes?: Uint8Array | null;
  /** Optional known submission id from an earlier lookup to skip a redundant SELECT. */
  existingSubmissionId?: number | null;
}

async function writeSubmissionChunksBatched(
  env: WorkerEnv,
  submissionId: number,
  chunks: readonly string[]
): Promise<void> {
  for (let i = 0; i < chunks.length; i += CHUNKS_PER_WRITE_BATCH) {
    const batch = chunks.slice(i, i + CHUNKS_PER_WRITE_BATCH).map((data, offset) =>
      env.DB.prepare(
        'INSERT INTO presentation_file_chunks (submission_id, chunk_index, data) VALUES (?, ?, ?)'
      ).bind(submissionId, i + offset, data)
    );
    await env.DB.batch(batch);
  }
}

async function updateExistingSubmissionWithChunks(
  env: WorkerEnv,
  submissionId: number,
  params: UpsertSubmissionParams,
  fileSize: number,
  chunks: readonly string[]
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM presentation_file_chunks WHERE submission_id = ?').bind(
      submissionId
    ),
    env.DB.prepare(
      `UPDATE presentation_submissions
       SET display_name = ?,
           seat_number = ?,
           group_label = ?,
           members_text = ?,
           title = ?,
           note = ?,
           submission_type = ?,
           link_url = ?,
           file_name = ?,
           file_mime = ?,
           file_size = ?,
           chunk_count = ?,
           file_cleared = 0,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).bind(
      params.displayName,
      params.seatNumber,
      params.groupLabel,
      params.membersText,
      params.title,
      params.note,
      params.submissionType,
      params.submissionType === 'link' ? params.linkUrl : '',
      params.submissionType === 'file' ? params.fileName : '',
      params.submissionType === 'file' ? params.fileMime : '',
      fileSize,
      chunks.length,
      submissionId
    ),
  ]);

  if (chunks.length > 0) {
    await writeSubmissionChunksBatched(env, submissionId, chunks);
  }
}

export async function upsertPresentationSubmission(
  env: WorkerEnv,
  params: UpsertSubmissionParams
): Promise<PresentationSubmission> {
  let existingId: number | null;
  if (params.existingSubmissionId !== undefined) {
    existingId = params.existingSubmissionId;
  } else {
    const existing = await env.DB.prepare(
      'SELECT * FROM presentation_submissions WHERE presentation_id = ? AND user_id = ?'
    )
      .bind(params.presentationId, params.userId)
      .first<RawSubmissionRow>();
    existingId = existing ? Number(existing.id) : null;
  }

  const chunks: string[] = [];
  let fileSize = 0;
  if (params.submissionType === 'file' && params.fileBytes) {
    fileSize = params.fileBytes.byteLength;
    for (let offset = 0; offset < fileSize; offset += SLIDE_CHUNK_BYTES) {
      const slice = params.fileBytes.subarray(
        offset,
        Math.min(offset + SLIDE_CHUNK_BYTES, fileSize)
      );
      chunks.push(uint8ArrayToBase64(slice));
    }
  }

  let submissionId: number;
  if (existingId !== null) {
    submissionId = existingId;
    await updateExistingSubmissionWithChunks(env, submissionId, params, fileSize, chunks);
  } else {
    try {
      const insertRes = await env.DB.prepare(
        `INSERT INTO presentation_submissions
           (presentation_id, user_id, display_name, seat_number, group_label, members_text, title, note,
            submission_type, link_url, file_name, file_mime, file_size, chunk_count, file_cleared,
            presented, presented_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      )
        .bind(
          params.presentationId,
          params.userId,
          params.displayName,
          params.seatNumber,
          params.groupLabel,
          params.membersText,
          params.title,
          params.note,
          params.submissionType,
          params.submissionType === 'link' ? params.linkUrl : '',
          params.submissionType === 'file' ? params.fileName : '',
          params.submissionType === 'file' ? params.fileMime : '',
          fileSize,
          chunks.length
        )
        .run();

      submissionId = Number(insertRes.meta?.last_row_id ?? 0);

      if (chunks.length > 0) {
        try {
          await writeSubmissionChunksBatched(env, submissionId, chunks);
        } catch (err) {
          // Roll back the metadata row if chunk persistence failed.
          await env.DB.batch([
            env.DB.prepare('DELETE FROM presentation_file_chunks WHERE submission_id = ?').bind(
              submissionId
            ),
            env.DB.prepare('DELETE FROM presentation_submissions WHERE id = ?').bind(submissionId),
          ]).catch(() => undefined);
          throw err;
        }
      }
    } catch (err) {
      // Concurrent double-submit can hit UNIQUE(presentation_id, user_id); recover via update.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/unique/i.test(msg)) throw err;
      const raced = await env.DB.prepare(
        'SELECT * FROM presentation_submissions WHERE presentation_id = ? AND user_id = ?'
      )
        .bind(params.presentationId, params.userId)
        .first<RawSubmissionRow>();
      if (!raced) throw err;
      submissionId = Number(raced.id);
      await updateExistingSubmissionWithChunks(env, submissionId, params, fileSize, chunks);
    }
  }

  const saved = await getSubmissionById(env, params.presentationId, submissionId);
  if (!saved) {
    throw new Error('Failed to load saved submission');
  }
  return saved;
}

export async function updateSubmissionByAdmin(
  env: WorkerEnv,
  presentationId: number,
  submissionId: number,
  input: AdminUpdateSubmissionRequest
): Promise<PresentationSubmission | null> {
  const existing = await env.DB.prepare(
    'SELECT * FROM presentation_submissions WHERE id = ? AND presentation_id = ?'
  )
    .bind(submissionId, presentationId)
    .first<RawSubmissionRow>();
  if (!existing) return null;

  await env.DB.prepare(
    `UPDATE presentation_submissions
     SET presented = ?,
         presented_order = ?,
         group_label = ?,
         members_text = ?,
         title = ?,
         note = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND presentation_id = ?`
  )
    .bind(
      input.presented !== undefined ? (input.presented ? 1 : 0) : Number(existing.presented ?? 0),
      input.presentedOrder !== undefined ? input.presentedOrder : existing.presented_order,
      input.groupLabel !== undefined ? input.groupLabel : (existing.group_label ?? ''),
      input.membersText !== undefined ? input.membersText : (existing.members_text ?? ''),
      input.title !== undefined ? input.title : (existing.title ?? ''),
      input.note !== undefined ? input.note : (existing.note ?? ''),
      submissionId,
      presentationId
    )
    .run();

  return getSubmissionById(env, presentationId, submissionId);
}

export async function deletePresentationSubmission(
  env: WorkerEnv,
  presentationId: number,
  submissionId: number
): Promise<boolean> {
  const existing = await env.DB.prepare(
    'SELECT id FROM presentation_submissions WHERE id = ? AND presentation_id = ?'
  )
    .bind(submissionId, presentationId)
    .first<{ id: number }>();
  if (!existing) return false;

  await env.DB.batch([
    env.DB.prepare('DELETE FROM presentation_file_chunks WHERE submission_id = ?').bind(
      submissionId
    ),
    env.DB.prepare('DELETE FROM presentation_submissions WHERE id = ? AND presentation_id = ?').bind(
      submissionId,
      presentationId
    ),
  ]);
  return true;
}

export async function readSubmissionChunksRange(
  env: WorkerEnv,
  submissionId: number,
  startIndex: number,
  endIndexExclusive: number
): Promise<Array<{ chunkIndex: number; data: string }>> {
  const res = await env.DB.prepare(
    `SELECT chunk_index, data
     FROM presentation_file_chunks
     WHERE submission_id = ? AND chunk_index >= ? AND chunk_index < ?
     ORDER BY chunk_index ASC`
  )
    .bind(submissionId, startIndex, endIndexExclusive)
    .all<{ chunk_index: number; data: string }>();

  return (res.results ?? []).map((r) => ({
    chunkIndex: Number(r.chunk_index),
    data: String(r.data ?? ''),
  }));
}

export async function getSubmissionChunkCount(
  env: WorkerEnv,
  submissionId: number
): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT chunk_count FROM presentation_submissions WHERE id = ?'
  )
    .bind(submissionId)
    .first<{ chunk_count: number | null }>();
  return Number(row?.chunk_count ?? 0);
}

// ---------------------------------------------------------------------------
// Quick Slides (Unassigned direct uploads, ordered by upload time ASC)
// ---------------------------------------------------------------------------

export async function listQuickSlides(
  env: WorkerEnv,
  filterUserId?: string
): Promise<QuickSlide[]> {
  if (filterUserId) {
    const res = await env.DB.prepare(
      `SELECT * FROM quick_slides
       WHERE user_id = ?
       ORDER BY created_at ASC, id ASC`
    )
      .bind(filterUserId)
      .all<RawQuickSlideRow>();
    return (res.results ?? []).map(mapQuickSlideRow);
  }
  const res = await env.DB.prepare(
    `SELECT * FROM quick_slides
     ORDER BY created_at ASC, id ASC`
  ).all<RawQuickSlideRow>();
  return (res.results ?? []).map(mapQuickSlideRow);
}

export async function getQuickSlideWithChunkCount(
  env: WorkerEnv,
  slideId: number
): Promise<{ slide: QuickSlide; chunkCount: number } | null> {
  const row = await env.DB.prepare('SELECT * FROM quick_slides WHERE id = ?')
    .bind(slideId)
    .first<RawQuickSlideRow>();
  if (!row) return null;
  return {
    slide: mapQuickSlideRow(row),
    chunkCount: Number(row.chunk_count ?? 0),
  };
}

export async function getQuickSlideById(
  env: WorkerEnv,
  slideId: number
): Promise<QuickSlide | null> {
  const found = await getQuickSlideWithChunkCount(env, slideId);
  return found ? found.slide : null;
}

export interface CreateQuickSlideParams {
  userId: string;
  displayName: string;
  seatNumber: number | null;
  title: string;
  note: string;
  submissionType: SlideSubmissionType;
  linkUrl: string;
  fileName: string;
  fileMime: string;
  fileBytes: Uint8Array | null;
}

export async function createQuickSlide(
  env: WorkerEnv,
  params: CreateQuickSlideParams
): Promise<QuickSlide> {
  const chunks: string[] = [];
  let fileSize = 0;

  if (params.submissionType === 'file' && params.fileBytes) {
    fileSize = params.fileBytes.byteLength;
    for (let offset = 0; offset < fileSize; offset += SLIDE_CHUNK_BYTES) {
      const slice = params.fileBytes.subarray(
        offset,
        Math.min(offset + SLIDE_CHUNK_BYTES, fileSize)
      );
      chunks.push(uint8ArrayToBase64(slice));
    }
  }

  const insertRes = await env.DB.prepare(
    `INSERT INTO quick_slides
       (user_id, display_name, seat_number, title, note,
        submission_type, link_url, file_name, file_mime, file_size, chunk_count, file_cleared,
        presented, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  )
    .bind(
      params.userId,
      params.displayName,
      params.seatNumber,
      params.title,
      params.note,
      params.submissionType,
      params.submissionType === 'link' ? params.linkUrl : '',
      params.submissionType === 'file' ? params.fileName : '',
      params.submissionType === 'file' ? params.fileMime : '',
      fileSize,
      chunks.length
    )
    .run();

  const slideId = Number(insertRes.meta?.last_row_id ?? 0);
  if (chunks.length > 0) {
    try {
      for (let i = 0; i < chunks.length; i += CHUNKS_PER_WRITE_BATCH) {
        const batch = chunks.slice(i, i + CHUNKS_PER_WRITE_BATCH).map((data, offset) =>
          env.DB.prepare(
            'INSERT INTO quick_slide_chunks (slide_id, chunk_index, data) VALUES (?, ?, ?)'
          ).bind(slideId, i + offset, data)
        );
        await env.DB.batch(batch);
      }
    } catch (err) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM quick_slide_chunks WHERE slide_id = ?').bind(slideId),
        env.DB.prepare('DELETE FROM quick_slides WHERE id = ?').bind(slideId),
      ]).catch(() => undefined);
      throw err;
    }
  }

  const saved = await getQuickSlideById(env, slideId);
  if (!saved) {
    throw new Error('Failed to load created quick slide');
  }
  return saved;
}

export async function updateQuickSlide(
  env: WorkerEnv,
  slideId: number,
  input: UpdateQuickSlideRequest
): Promise<QuickSlide | null> {
  const existing = await env.DB.prepare('SELECT * FROM quick_slides WHERE id = ?')
    .bind(slideId)
    .first<RawQuickSlideRow>();
  if (!existing) return null;

  await env.DB.prepare(
    `UPDATE quick_slides
     SET presented = ?,
         title = ?,
         note = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  )
    .bind(
      input.presented !== undefined ? (input.presented ? 1 : 0) : Number(existing.presented ?? 0),
      input.title !== undefined ? input.title : (existing.title ?? ''),
      input.note !== undefined ? input.note : (existing.note ?? ''),
      slideId
    )
    .run();

  return getQuickSlideById(env, slideId);
}

export async function deleteQuickSlide(env: WorkerEnv, slideId: number): Promise<boolean> {
  const existing = await env.DB.prepare('SELECT id FROM quick_slides WHERE id = ?')
    .bind(slideId)
    .first<{ id: number }>();
  if (!existing) return false;

  await env.DB.batch([
    env.DB.prepare('DELETE FROM quick_slide_chunks WHERE slide_id = ?').bind(slideId),
    env.DB.prepare('DELETE FROM quick_slides WHERE id = ?').bind(slideId),
  ]);
  return true;
}

export async function clearAllQuickSlideFiles(
  env: WorkerEnv
): Promise<{ clearedCount: number; freedBytes: number }> {
  const stats = await env.DB.prepare(
    `SELECT COUNT(*) AS file_count,
            COALESCE(SUM(file_size), 0) AS used_bytes
     FROM quick_slides
     WHERE submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0`
  ).first<{ file_count: number; used_bytes: number }>();

  await env.DB.batch([
    env.DB.prepare('DELETE FROM quick_slide_chunks'),
    env.DB.prepare(
      `UPDATE quick_slides
       SET chunk_count = 0,
           file_cleared = CASE WHEN submission_type = 'file' THEN 1 ELSE file_cleared END,
           updated_at = CURRENT_TIMESTAMP
       WHERE submission_type = 'file'`
    ),
  ]);

  return {
    clearedCount: Number(stats?.file_count ?? 0),
    freedBytes: Number(stats?.used_bytes ?? 0),
  };
}

export async function readQuickSlideChunksRange(
  env: WorkerEnv,
  slideId: number,
  startIndex: number,
  endIndexExclusive: number
): Promise<Array<{ chunkIndex: number; data: string }>> {
  const res = await env.DB.prepare(
    `SELECT chunk_index, data
     FROM quick_slide_chunks
     WHERE slide_id = ? AND chunk_index >= ? AND chunk_index < ?
     ORDER BY chunk_index ASC`
  )
    .bind(slideId, startIndex, endIndexExclusive)
    .all<{ chunk_index: number; data: string }>();

  return (res.results ?? []).map((r) => ({
    chunkIndex: Number(r.chunk_index),
    data: String(r.data ?? ''),
  }));
}

export async function getQuickSlideChunkCount(env: WorkerEnv, slideId: number): Promise<number> {
  const row = await env.DB.prepare('SELECT chunk_count FROM quick_slides WHERE id = ?')
    .bind(slideId)
    .first<{ chunk_count: number | null }>();
  return Number(row?.chunk_count ?? 0);
}

// ---------------------------------------------------------------------------
// Classroom Desk Time-Limited Access Keys
// ---------------------------------------------------------------------------

export async function createClassroomAccessKey(
  env: WorkerEnv,
  params: {
    keyHash: string;
    keyHint: string;
    label: string;
    createdByUserId: string;
    expiresAt: number;
  }
): Promise<ClassroomAccessKey> {
  const res = await env.DB.prepare(
    `INSERT INTO classroom_access_keys
       (key_hash, key_hint, label, created_by_user_id, expires_at, revoked_at, last_used_at, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, CURRENT_TIMESTAMP)`
  )
    .bind(
      params.keyHash,
      params.keyHint,
      params.label,
      params.createdByUserId,
      params.expiresAt
    )
    .run();

  const id = Number(res.meta?.last_row_id ?? 0);
  const created = await getClassroomAccessKeyById(env, id);
  if (!created) {
    throw new Error('Failed to load created classroom access key');
  }
  return created;
}

export async function getClassroomAccessKeyById(
  env: WorkerEnv,
  id: number
): Promise<ClassroomAccessKey | null> {
  const row = await env.DB.prepare('SELECT * FROM classroom_access_keys WHERE id = ?')
    .bind(id)
    .first<RawClassroomAccessKeyRow>();
  return row ? mapClassroomKeyRow(row) : null;
}

export async function listClassroomAccessKeys(
  env: WorkerEnv,
  limit = 20
): Promise<ClassroomAccessKey[]> {
  const res = await env.DB.prepare(
    `SELECT * FROM classroom_access_keys
     ORDER BY id DESC
     LIMIT ?`
  )
    .bind(limit)
    .all<RawClassroomAccessKeyRow>();
  const now = Date.now();
  return (res.results ?? []).map((r) => mapClassroomKeyRow(r, now));
}

export async function findActiveClassroomAccessKeyByHash(
  env: WorkerEnv,
  keyHash: string,
  nowMs: number = Date.now()
): Promise<ClassroomAccessKey | null> {
  const row = await env.DB.prepare(
    `SELECT * FROM classroom_access_keys
     WHERE key_hash = ? AND revoked_at IS NULL AND expires_at > ?`
  )
    .bind(keyHash, nowMs)
    .first<RawClassroomAccessKeyRow>();
  return row ? mapClassroomKeyRow(row, nowMs) : null;
}

export async function touchClassroomAccessKeyLastUsed(
  env: WorkerEnv,
  id: number,
  nowMs: number = Date.now()
): Promise<void> {
  await env.DB.prepare(
    'UPDATE classroom_access_keys SET last_used_at = ? WHERE id = ?'
  )
    .bind(nowMs, id)
    .run();
}

export async function revokeClassroomAccessKey(
  env: WorkerEnv,
  id: number,
  nowMs: number = Date.now()
): Promise<boolean> {
  const existing = await env.DB.prepare('SELECT id FROM classroom_access_keys WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) return false;
  await env.DB.prepare(
    'UPDATE classroom_access_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?'
  )
    .bind(nowMs, id)
    .run();
  return true;
}

