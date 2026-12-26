// D1 repository for Google Classroom OAuth state, synced courses, and cached coursework/announcements.

import type { WorkerEnv } from '../env.ts';
import { addDaysToKey, isValidDateKey } from '../../../shared/dates.ts';

export interface GoogleClassroomAuthRow {
  readonly account_email: string;
  readonly encrypted_access_token: string;
  readonly encrypted_refresh_token: string;
  readonly token_expires_at: number;
  readonly scope: string;
  readonly connected_at: number;
  readonly last_synced_at: number;
  readonly last_error: string;
}

export interface GoogleClassroomCourse {
  readonly courseId: string;
  readonly name: string;
  readonly section: string;
  readonly descriptionHeading: string;
  readonly alternateLink: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

export interface GoogleClassroomSyncedTaskRecord {
  readonly slotKey: string;
  readonly date: string;
  readonly week: number;
  readonly dayOfWeek: number;
  readonly dayName: string;
  readonly period: number;
  readonly periodName: string;
  readonly subject: string;
  readonly category: string;
  readonly text: string;
  readonly addedAt: string;
}

export interface GoogleClassroomItem {
  readonly itemKey: string;
  readonly courseId: string;
  readonly courseName: string;
  readonly itemType: 'coursework' | 'announcement';
  readonly title: string;
  readonly description: string;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly alternateLink: string;
  readonly publishedAt: string;
  readonly updatedAt: string;
  readonly todoSynced: boolean;
  readonly syncedTaskCount: number;
  readonly syncedTasks: readonly GoogleClassroomSyncedTaskRecord[];
  readonly fetchedAt: number;
}

interface RawCourseRow {
  course_id: string;
  name: string;
  section: string;
  description_heading: string;
  alternate_link: string;
  enabled: number;
  updated_at: string;
}

interface RawItemRow {
  item_key: string;
  course_id: string;
  course_name: string;
  item_type: 'coursework' | 'announcement';
  title: string;
  description: string;
  due_date: string | null;
  due_time: string | null;
  alternate_link: string;
  published_at: string;
  updated_at: string;
  todo_synced: number;
  synced_task_count: number;
  synced_tasks_json?: string | null;
  fetched_at: number;
}

function parseSyncedTasksJson(raw?: string | null): GoogleClassroomSyncedTaskRecord[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is GoogleClassroomSyncedTaskRecord =>
        Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).text === 'string')
    );
  } catch {
    return [];
  }
}

function mapCourse(r: RawCourseRow): GoogleClassroomCourse {
  return {
    courseId: r.course_id,
    name: r.name,
    section: r.section ?? '',
    descriptionHeading: r.description_heading ?? '',
    alternateLink: r.alternate_link ?? '',
    enabled: Number(r.enabled ?? 1) === 1,
    updatedAt: r.updated_at ?? '',
  };
}

function mapItem(r: RawItemRow): GoogleClassroomItem {
  return {
    itemKey: r.item_key,
    courseId: r.course_id,
    courseName: r.course_name,
    itemType: r.item_type === 'announcement' ? 'announcement' : 'coursework',
    title: r.title,
    description: r.description ?? '',
    dueDate: r.due_date ?? null,
    dueTime: r.due_time ?? null,
    alternateLink: r.alternate_link ?? '',
    publishedAt: r.published_at ?? '',
    updatedAt: r.updated_at ?? '',
    todoSynced: Number(r.todo_synced ?? 0) === 1,
    syncedTaskCount: Number(r.synced_task_count ?? 0),
    syncedTasks: parseSyncedTasksJson(r.synced_tasks_json),
    fetchedAt: Number(r.fetched_at ?? 0),
  };
}

export async function getGoogleClassroomAuth(
  env: WorkerEnv
): Promise<GoogleClassroomAuthRow | null> {
  try {
    const row = await env.DB.prepare(
      `SELECT account_email, encrypted_access_token, encrypted_refresh_token,
              token_expires_at, scope, connected_at, last_synced_at, last_error
       FROM google_classroom_auth WHERE id = 1`
    ).first<GoogleClassroomAuthRow>();
    return row ?? null;
  } catch {
    // Table may not exist yet before migration 0010 is applied.
    return null;
  }
}

export async function saveGoogleClassroomAuth(
  env: WorkerEnv,
  data: {
    accountEmail: string;
    encryptedAccessToken: string;
    encryptedRefreshToken: string;
    tokenExpiresAt: number;
    scope: string;
    connectedAt?: number;
  }
): Promise<void> {
  const now = data.connectedAt ?? Date.now();
  await env.DB.prepare(
    `INSERT INTO google_classroom_auth
       (id, account_email, encrypted_access_token, encrypted_refresh_token,
        token_expires_at, scope, connected_at, last_error, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, '', CURRENT_TIMESTAMP)
     ON CONFLICT(id) DO UPDATE SET
       account_email = excluded.account_email,
       encrypted_access_token = excluded.encrypted_access_token,
       encrypted_refresh_token = CASE
         WHEN excluded.encrypted_refresh_token <> '' THEN excluded.encrypted_refresh_token
         ELSE google_classroom_auth.encrypted_refresh_token
       END,
       token_expires_at = excluded.token_expires_at,
       scope = excluded.scope,
       connected_at = excluded.connected_at,
       last_error = '',
       updated_at = CURRENT_TIMESTAMP`
  )
    .bind(
      data.accountEmail,
      data.encryptedAccessToken,
      data.encryptedRefreshToken,
      data.tokenExpiresAt,
      data.scope,
      now
    )
    .run();
}

export async function updateGoogleClassroomTokens(
  env: WorkerEnv,
  encryptedAccessToken: string,
  tokenExpiresAt: number
): Promise<void> {
  await env.DB.prepare(
    `UPDATE google_classroom_auth
     SET encrypted_access_token = ?, token_expires_at = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = 1`
  )
    .bind(encryptedAccessToken, tokenExpiresAt)
    .run();
}

export async function recordGoogleClassroomSyncStatus(
  env: WorkerEnv,
  opts: { lastSyncedAt?: number; lastError?: string }
): Promise<void> {
  if (opts.lastSyncedAt !== undefined) {
    await env.DB.prepare(
      `UPDATE google_classroom_auth
       SET last_synced_at = ?, last_error = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = 1`
    )
      .bind(opts.lastSyncedAt, (opts.lastError ?? '').slice(0, 300))
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE google_classroom_auth
       SET last_error = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = 1`
    )
      .bind((opts.lastError ?? '').slice(0, 300))
      .run();
  }
}

export async function clearGoogleClassroomAuth(env: WorkerEnv): Promise<void> {
  await env.DB.prepare('DELETE FROM google_classroom_auth WHERE id = 1').run();
}

export async function upsertGoogleClassroomCourses(
  env: WorkerEnv,
  courses: ReadonlyArray<{
    courseId: string;
    name: string;
    section: string;
    descriptionHeading: string;
    alternateLink: string;
  }>
): Promise<void> {
  if (courses.length === 0) return;
  const stmts = courses.map((c) =>
    env.DB.prepare(
      `INSERT INTO google_classroom_courses
         (course_id, name, section, description_heading, alternate_link, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
       ON CONFLICT(course_id) DO UPDATE SET
         name = excluded.name,
         section = excluded.section,
         description_heading = excluded.description_heading,
         alternate_link = excluded.alternate_link,
         updated_at = CURRENT_TIMESTAMP`
    ).bind(c.courseId, c.name, c.section, c.descriptionHeading, c.alternateLink)
  );
  await env.DB.batch(stmts);
}

export async function listGoogleClassroomCourses(
  env: WorkerEnv
): Promise<GoogleClassroomCourse[]> {
  try {
    const res = await env.DB.prepare(
      `SELECT course_id, name, section, description_heading, alternate_link, enabled, updated_at
       FROM google_classroom_courses
       ORDER BY enabled DESC, name ASC`
    ).all<RawCourseRow>();
    return (res.results ?? []).map(mapCourse);
  } catch {
    return [];
  }
}

export async function setGoogleClassroomCourseEnabled(
  env: WorkerEnv,
  courseId: string,
  enabled: boolean
): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE google_classroom_courses
     SET enabled = ?, updated_at = CURRENT_TIMESTAMP
     WHERE course_id = ?`
  )
    .bind(enabled ? 1 : 0, courseId)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

export async function upsertGoogleClassroomItems(
  env: WorkerEnv,
  items: ReadonlyArray<{
    itemKey: string;
    courseId: string;
    courseName: string;
    itemType: 'coursework' | 'announcement';
    title: string;
    description: string;
    dueDate: string | null;
    dueTime: string | null;
    alternateLink: string;
    publishedAt: string;
    updatedAt: string;
    fetchedAt: number;
  }>
): Promise<void> {
  if (items.length === 0) return;
  const chunkSize = 40;
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const stmts = chunk.map((it) =>
      env.DB.prepare(
        `INSERT INTO google_classroom_items
           (item_key, course_id, course_name, item_type, title, description,
            due_date, due_time, alternate_link, published_at, updated_at,
            todo_synced, synced_task_count, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
         ON CONFLICT(item_key) DO UPDATE SET
           course_name = excluded.course_name,
           title = excluded.title,
           description = excluded.description,
           due_date = excluded.due_date,
           due_time = excluded.due_time,
           alternate_link = excluded.alternate_link,
           published_at = excluded.published_at,
           updated_at = excluded.updated_at,
           fetched_at = excluded.fetched_at`
      ).bind(
        it.itemKey,
        it.courseId,
        it.courseName,
        it.itemType,
        it.title,
        it.description,
        it.dueDate,
        it.dueTime,
        it.alternateLink,
        it.publishedAt,
        it.updatedAt,
        it.fetchedAt
      )
    );
    await env.DB.batch(stmts);
  }
}

export async function listUnsyncedGoogleClassroomItems(
  env: WorkerEnv,
  todayKey: string,
  limit = 8
): Promise<GoogleClassroomItem[]> {
  try {
    const res = await env.DB.prepare(
      `SELECT i.*
       FROM google_classroom_items i
       INNER JOIN google_classroom_courses c ON c.course_id = i.course_id AND c.enabled = 1
       WHERE i.todo_synced = 0
         AND (
           (i.item_type = 'coursework' AND (i.due_date IS NULL OR i.due_date >= ?))
           OR i.item_type = 'announcement'
         )
       ORDER BY i.updated_at DESC
       LIMIT ?`
    )
      .bind(todayKey, limit)
      .all<RawItemRow>();
    return (res.results ?? []).map(mapItem);
  } catch {
    return [];
  }
}

export async function markGoogleClassroomItemsSynced(
  env: WorkerEnv,
  entries: ReadonlyArray<{
    itemKey: string;
    taskCount: number;
    syncedTasks?: readonly GoogleClassroomSyncedTaskRecord[];
  }>
): Promise<void> {
  if (entries.length === 0) return;
  const stmts = entries.map((e) =>
    env.DB.prepare(
      `UPDATE google_classroom_items
       SET todo_synced = 1,
           synced_task_count = ?,
           synced_tasks_json = ?
       WHERE item_key = ?`
    ).bind(e.taskCount, JSON.stringify(e.syncedTasks ?? []), e.itemKey)
  );
  await env.DB.batch(stmts);
}

export async function listRecentGoogleClassroomItems(
  env: WorkerEnv,
  limit = 40
): Promise<GoogleClassroomItem[]> {
  try {
    const res = await env.DB.prepare(
      `SELECT i.*
       FROM google_classroom_items i
       INNER JOIN google_classroom_courses c ON c.course_id = i.course_id AND c.enabled = 1
       ORDER BY
         COALESCE(NULLIF(i.updated_at, ''), NULLIF(i.published_at, ''), '') DESC,
         i.fetched_at DESC
       LIMIT ?`
    )
      .bind(limit)
      .all<RawItemRow>();
    return (res.results ?? []).map(mapItem);
  } catch {
    return [];
  }
}

export async function listSyncedGoogleClassroomItems(
  env: WorkerEnv,
  limit = 60
): Promise<GoogleClassroomItem[]> {
  try {
    const res = await env.DB.prepare(
      `SELECT i.*
       FROM google_classroom_items i
       WHERE i.synced_task_count > 0
       ORDER BY i.fetched_at DESC, i.updated_at DESC
       LIMIT ?`
    )
      .bind(limit)
      .all<RawItemRow>();
    return (res.results ?? []).map(mapItem);
  } catch {
    return [];
  }
}

export async function countGoogleClassroomItems(env: WorkerEnv): Promise<number> {
  try {
    const row = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM google_classroom_items'
    ).first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Cache retention policy for cached Google Classroom items.
// Shared by the sync service (to filter items before ingest/AI context) and by
// pruneStaleGoogleClassroomItems (to delete stale rows from D1).
// ---------------------------------------------------------------------------

export const GOOGLE_CLASSROOM_ANNOUNCEMENT_RETENTION_DAYS = 14;
export const GOOGLE_CLASSROOM_UNDATED_COURSEWORK_RETENTION_DAYS = 30;

export interface GoogleClassroomRetentionItem {
  readonly itemType: 'coursework' | 'announcement';
  readonly dueDate: string | null;
  readonly updatedAt: string;
  readonly publishedAt: string;
}

function extractDateKeyPrefix(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.length < 10) return null;
  const prefix = value.slice(0, 10);
  return isValidDateKey(prefix) ? prefix : null;
}

/** Date key from updatedAt, falling back to publishedAt when updatedAt has no valid date. */
function itemDateKeyPrefix(item: Pick<GoogleClassroomRetentionItem, 'updatedAt' | 'publishedAt'>): string | null {
  return extractDateKeyPrefix(item.updatedAt) ?? extractDateKeyPrefix(item.publishedAt);
}

export function isStaleClassroomItem(
  item: GoogleClassroomRetentionItem,
  todayKey: string
): boolean {
  if (item.itemType === 'announcement') {
    const dateKey = itemDateKeyPrefix(item);
    if (!dateKey) return true;
    const cutoff = addDaysToKey(todayKey, -GOOGLE_CLASSROOM_ANNOUNCEMENT_RETENTION_DAYS);
    return dateKey < cutoff;
  }

  const dueKey = extractDateKeyPrefix(item.dueDate);
  if (dueKey) return dueKey < todayKey;

  const dateKey = itemDateKeyPrefix(item);
  if (!dateKey) return true;
  const cutoff = addDaysToKey(todayKey, -GOOGLE_CLASSROOM_UNDATED_COURSEWORK_RETENTION_DAYS);
  return dateKey < cutoff;
}

// SQL mirrors of the helpers above. A valid prefix is exactly "YYYY-MM-DD" for a
// real calendar date in years 0100-9999 (matching isValidDateKey), so SQL and JS
// classify every row identically.
const SQL_ISO_DATE_PREFIX_GLOB = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

function sqlDatePrefix(column: string): string {
  return `substr(${column}, 1, 10)`;
}

/** Evaluates to 1 when the column's first 10 chars are a valid YYYY-MM-DD date key, else 0. */
function sqlHasValidDatePrefix(column: string): string {
  const prefix = sqlDatePrefix(column);
  return `COALESCE((${prefix} GLOB '${SQL_ISO_DATE_PREFIX_GLOB}' AND substr(${prefix}, 1, 4) >= '0100' AND date(${prefix}) = ${prefix}), 0)`;
}

/** Evaluates to the valid date prefix of updated_at, else published_at, else ''. */
function sqlItemDatePrefix(): string {
  return `COALESCE(
    CASE WHEN ${sqlHasValidDatePrefix('updated_at')} = 1 THEN ${sqlDatePrefix('updated_at')} END,
    CASE WHEN ${sqlHasValidDatePrefix('published_at')} = 1 THEN ${sqlDatePrefix('published_at')} END,
    ''
  )`;
}

export async function pruneStaleGoogleClassroomItems(
  env: WorkerEnv,
  todayKey: string
): Promise<number> {
  try {
    const announcementCutoff = addDaysToKey(
      todayKey,
      -GOOGLE_CLASSROOM_ANNOUNCEMENT_RETENTION_DAYS
    );
    const undatedCutoff = addDaysToKey(
      todayKey,
      -GOOGLE_CLASSROOM_UNDATED_COURSEWORK_RETENTION_DAYS
    );
    const itemDatePrefix = sqlItemDatePrefix();
    const validDueDate = sqlHasValidDatePrefix('due_date');
    const res = await env.DB.prepare(
      `DELETE FROM google_classroom_items
       WHERE synced_task_count = 0
         AND (
           (
             item_type = 'announcement'
             AND ${itemDatePrefix} < ?
           )
           OR (
             item_type = 'coursework'
             AND (
               (${validDueDate} = 1 AND ${sqlDatePrefix('due_date')} < ?)
               OR (${validDueDate} = 0 AND ${itemDatePrefix} < ?)
             )
           )
         )`
    )
      .bind(announcementCutoff, todayKey, undatedCutoff)
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch (err) {
    console.error('[google-classroom] prune failed', err);
    return 0;
  }
}
