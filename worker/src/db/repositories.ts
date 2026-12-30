// Typed Cloudflare D1 repository layer with short-TTL read caching and
// hourly write-throttling on users.last_seen to stay well under D1 free-tier ceilings.

import {
  ENV_FALLBACK_SETTING_MAP,
  ENV_ONLY_SETTING_KEYS,
  ENV_SETTING_MAP,
  getEnvAdminUserIds,
  readEnvString,
  type WorkerEnv,
} from '../env.ts';
import { getCached, invalidateCachePrefix, setCached } from './cache.ts';
import { invalidateLeaderboardCache } from '../services/edgeCache.ts';
import { pointsForCategory } from '../../../shared/school.ts';
import { getTaipeiNowParts, weekOf } from '../../../shared/dates.ts';
import type {
  CreateScheduleRequest,
  LeaderboardEntry,
  LineGroup,
  PendingTaskRecord,
  ScheduleItem,
  TodoItem,
  TodoStore,
  UpdateScheduleRequest,
  UserRecord,
} from '../../../shared/contracts.ts';

const SETTINGS_CACHE_TTL_MS = 60_000;
const SCHEDULES_CACHE_TTL_MS = 30_000;
const LAST_SEEN_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

const SEAT_MIN = 1;
const SEAT_MAX = 99;

// ---------------------------------------------------------------------------
// Settings (Env-only secrets enforcement)
// ---------------------------------------------------------------------------

export interface SettingsMap {
  readonly [key: string]: string;
}

function settingsCacheKey(env: WorkerEnv): string {
  // Scope per env binding hint so tests with distinct env objects do not collide.
  return `settings:${readEnvString(env, 'LINE_GROUP_ID')}:${readEnvString(env, 'SITE_URL')}`;
}

export function invalidateSettingsCache(): void {
  invalidateCachePrefix('settings:');
}

export async function getSettings(env: WorkerEnv): Promise<SettingsMap> {
  const cacheKey = settingsCacheKey(env);
  const cached = getCached<Record<string, string>>(cacheKey);
  if (cached) {
    return applyEnvOverrides(env, cached);
  }

  const res = await env.DB.prepare('SELECT key, value FROM settings').all<{
    key: string;
    value: string;
  }>();

  const dbMap: Record<string, string> = {};
  for (const row of res.results ?? []) {
    if (ENV_ONLY_SETTING_KEYS.has(row.key)) {
      continue;
    }
    dbMap[row.key] = row.value ?? '';
  }

  setCached(cacheKey, dbMap, SETTINGS_CACHE_TTL_MS);
  return applyEnvOverrides(env, dbMap);
}

function applyEnvOverrides(env: WorkerEnv, dbMap: Record<string, string>): SettingsMap {
  const merged: Record<string, string> = { ...dbMap };
  for (const [settingKey, envKey] of Object.entries(ENV_FALLBACK_SETTING_MAP)) {
    const existing = merged[settingKey];
    if (existing === undefined || existing === '') {
      const envVal = readEnvString(env, envKey);
      if (envVal) {
        merged[settingKey] = envVal;
      }
    }
  }
  for (const [settingKey, envKey] of Object.entries(ENV_SETTING_MAP)) {
    const envVal = readEnvString(env, envKey);
    if (envVal) {
      merged[settingKey] = envVal;
    }
  }
  return merged;
}

export async function getSetting(env: WorkerEnv, key: string): Promise<string | null> {
  const envKey = ENV_SETTING_MAP[key];
  if (envKey) {
    const envVal = readEnvString(env, envKey);
    if (envVal) return envVal;
  }
  if (ENV_ONLY_SETTING_KEYS.has(key)) {
    return null;
  }

  const all = await getSettings(env);
  const val = all[key];
  if (val !== undefined && val !== '') {
    return val;
  }

  if (key === 'weather_enabled') return '1';
  if (key === 'weather_location') return '臺北市';
  if (key === 'remind_time') return '18:00';
  if (key === 'is_active') return '1';
  return null;
}

export async function setSetting(env: WorkerEnv, key: string, value: string): Promise<void> {
  if (ENV_ONLY_SETTING_KEYS.has(key)) {
    throw new Error(`Setting "${key}" is env-only and cannot be stored in database`);
  }
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
  )
    .bind(key, value)
    .run();
  invalidateSettingsCache();
}

/**
 * Atomically claims a once-per-value setting (e.g. daily reminder idempotency key)
 * directly against D1 so cross-isolate stale caches or duplicate cron deliveries
 * cannot both proceed. Returns true iff this caller won the claim.
 */
export async function claimSettingOnce(
  env: WorkerEnv,
  key: string,
  value: string
): Promise<boolean> {
  if (ENV_ONLY_SETTING_KEYS.has(key)) {
    throw new Error(`Setting "${key}" is env-only and cannot be stored in database`);
  }
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, '', CURRENT_TIMESTAMP)`
    ).bind(key),
    env.DB.prepare(
      `UPDATE settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ? AND value <> ?`
    ).bind(value, key, value),
  ]);
  const claimed = Number(results[1]?.meta?.changes ?? 0) > 0;
  if (claimed) invalidateSettingsCache();
  return claimed;
}

/**
 * Atomically consumes a single-use setting value (e.g. OAuth state nonce) by clearing
 * it only when the stored value equals `expectedValue`. Returns true iff consumed.
 */
export async function consumeSettingIfEquals(
  env: WorkerEnv,
  key: string,
  expectedValue: string
): Promise<boolean> {
  if (!expectedValue) return false;
  const res = await env.DB.prepare(
    `UPDATE settings SET value = '', updated_at = CURRENT_TIMESTAMP WHERE key = ? AND value = ?`
  )
    .bind(key, expectedValue)
    .run();
  const consumed = Number(res.meta?.changes ?? 0) === 1;
  if (consumed) invalidateSettingsCache();
  return consumed;
}

/**
 * Atomically acquires a time-bounded lease stored as epoch-ms expiry in D1 settings.
 * Returns true iff the lease was free or expired and has now been claimed.
 */
export async function acquireSettingLease(
  env: WorkerEnv,
  key: string,
  nowMs: number,
  ttlMs: number
): Promise<boolean> {
  const leaseUntil = String(nowMs + ttlMs);
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, '0', CURRENT_TIMESTAMP)`
    ).bind(key),
    env.DB.prepare(
      `UPDATE settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ? AND (value = '' OR CAST(value AS INTEGER) < ?)`
    ).bind(leaseUntil, key, nowMs),
  ]);
  const acquired = Number(results[1]?.meta?.changes ?? 0) > 0;
  if (acquired) invalidateSettingsCache();
  return acquired;
}

export async function releaseSettingLease(env: WorkerEnv, key: string): Promise<void> {
  await setSetting(env, key, '0').catch(() => undefined);
}

export async function setSettingsBatch(
  env: WorkerEnv,
  updates: ReadonlyArray<readonly [string, string]>
): Promise<void> {
  if (updates.length === 0) return;
  for (const [key] of updates) {
    if (ENV_ONLY_SETTING_KEYS.has(key)) {
      throw new Error(`Setting "${key}" is env-only and cannot be stored in database`);
    }
  }
  const stmts = updates.map(([key, val]) =>
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
    ).bind(key, val)
  );
  await env.DB.batch(stmts);
  invalidateSettingsCache();
}

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------

interface RawScheduleRow {
  id: number;
  title: string;
  category: string | null;
  day_of_week: number | null;
  start_time: string;
  end_time: string;
  location: string | null;
  instructor: string | null;
  color: string | null;
  note: string | null;
  is_recurring: number;
  specific_date: string | null;
  created_at: string;
}

function mapScheduleRow(r: RawScheduleRow): ScheduleItem {
  return {
    id: r.id,
    title: r.title,
    category: r.category ?? 'course',
    day_of_week: r.day_of_week ?? null,
    start_time: r.start_time,
    end_time: r.end_time,
    location: r.location ?? null,
    instructor: r.instructor ?? null,
    color: r.color ?? '#4F46E5',
    note: r.note ?? null,
    is_recurring: r.is_recurring === 0 ? 0 : 1,
    specific_date: r.specific_date ?? null,
    created_at: r.created_at,
  };
}

export function invalidateSchedulesCache(): void {
  invalidateCachePrefix('schedules:');
}

export async function listSchedules(
  env: WorkerEnv,
  dayOfWeek?: number | null
): Promise<ScheduleItem[]> {
  const key = `schedules:${dayOfWeek ?? 'all'}`;
  const cached = getCached<ScheduleItem[]>(key);
  if (cached) return cached;

  let stmt: D1PreparedStatement;
  if (dayOfWeek !== undefined && dayOfWeek !== null && Number.isInteger(dayOfWeek)) {
    stmt = env.DB.prepare(
      'SELECT * FROM schedules WHERE day_of_week = ? ORDER BY day_of_week ASC, start_time ASC'
    ).bind(dayOfWeek);
  } else {
    stmt = env.DB.prepare('SELECT * FROM schedules ORDER BY day_of_week ASC, start_time ASC');
  }

  const res = await stmt.all<RawScheduleRow>();
  const rows = (res.results ?? []).map(mapScheduleRow);
  return setCached(key, rows, SCHEDULES_CACHE_TTL_MS);
}

export async function getScheduleById(env: WorkerEnv, id: number): Promise<ScheduleItem | null> {
  const row = await env.DB.prepare('SELECT * FROM schedules WHERE id = ?')
    .bind(id)
    .first<RawScheduleRow>();
  return row ? mapScheduleRow(row) : null;
}

export async function createSchedule(
  env: WorkerEnv,
  input: CreateScheduleRequest
): Promise<ScheduleItem> {
  const isRecurring =
    input.is_recurring === false || input.is_recurring === 0 ? 0 : 1;
  const res = await env.DB.prepare(
    `INSERT INTO schedules (
      title, category, day_of_week, start_time, end_time,
      location, instructor, color, note, is_recurring, specific_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      input.title,
      input.category ?? 'course',
      input.day_of_week ?? null,
      input.start_time,
      input.end_time,
      input.location ?? null,
      input.instructor ?? null,
      input.color ?? '#4F46E5',
      input.note ?? null,
      isRecurring,
      input.specific_date ?? null
    )
    .run();

  invalidateSchedulesCache();
  const id = Number(res.meta.last_row_id);
  const created = await getScheduleById(env, id);
  if (!created) {
    throw new Error('Failed to load newly created schedule');
  }
  return created;
}

export async function updateSchedule(
  env: WorkerEnv,
  id: number,
  input: UpdateScheduleRequest
): Promise<ScheduleItem | null> {
  const existing = await getScheduleById(env, id);
  if (!existing) return null;

  const isRecurring =
    input.is_recurring === undefined
      ? existing.is_recurring
      : input.is_recurring === false || input.is_recurring === 0
        ? 0
        : 1;

  await env.DB.prepare(
    `UPDATE schedules SET
      title = ?, category = ?, day_of_week = ?, start_time = ?, end_time = ?,
      location = ?, instructor = ?, color = ?, note = ?, is_recurring = ?, specific_date = ?
     WHERE id = ?`
  )
    .bind(
      input.title ?? existing.title,
      input.category ?? existing.category,
      input.day_of_week !== undefined ? input.day_of_week : existing.day_of_week,
      input.start_time ?? existing.start_time,
      input.end_time ?? existing.end_time,
      input.location !== undefined ? input.location : (existing.location ?? null),
      input.instructor !== undefined ? input.instructor : (existing.instructor ?? null),
      input.color ?? existing.color,
      input.note !== undefined ? input.note : (existing.note ?? null),
      isRecurring,
      input.specific_date !== undefined ? input.specific_date : (existing.specific_date ?? null),
      id
    )
    .run();

  invalidateSchedulesCache();
  return getScheduleById(env, id);
}

export async function deleteSchedule(env: WorkerEnv, id: number): Promise<boolean> {
  const res = await env.DB.prepare('DELETE FROM schedules WHERE id = ?').bind(id).run();
  invalidateSchedulesCache();
  return (res.meta.changes ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Todos
// ---------------------------------------------------------------------------

function parseTodosJson(raw: string): TodoStore {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: TodoStore = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      // Never copy prototype-named keys (legacy/tampered JSON could otherwise set
      // the prototype of `out` via the `__proto__` setter or shadow Object.prototype).
      if (
        k === '__proto__' ||
        k === 'prototype' ||
        Object.prototype.hasOwnProperty.call(Object.prototype, k)
      ) {
        continue;
      }
      if (Array.isArray(v)) {
        out[k] = v as TodoItem[];
      }
    }
    return out;
  } catch {
    return {};
  }
}

export interface TodoStoreSnapshot {
  readonly todos: TodoStore;
  readonly rawData: string | null;
  readonly updatedAt: string | null;
}

export async function getAllTodosWithMeta(env: WorkerEnv): Promise<TodoStoreSnapshot> {
  const row = await env.DB.prepare('SELECT data, updated_at FROM todos WHERE key = ?')
    .bind('all')
    .first<{ data: string; updated_at: string | null }>();
  if (!row || typeof row.data !== 'string') {
    return { todos: {}, rawData: null, updatedAt: null };
  }
  return {
    todos: row.data ? parseTodosJson(row.data) : {},
    rawData: row.data,
    updatedAt: row.updated_at ?? null,
  };
}

export async function getAllTodos(env: WorkerEnv): Promise<TodoStore> {
  const row = await env.DB.prepare('SELECT data FROM todos WHERE key = ?')
    .bind('all')
    .first<{ data: string }>();
  if (!row?.data) return {};
  return parseTodosJson(row.data);
}

export async function saveAllTodos(env: WorkerEnv, todos: TodoStore): Promise<string> {
  const nowIso = new Date().toISOString();
  const str = JSON.stringify(todos);
  await env.DB.prepare(
    `INSERT INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP`
  )
    .bind(str)
    .run();
  return nowIso;
}

export async function saveAllTodosIfUnchanged(
  env: WorkerEnv,
  todos: TodoStore,
  expectedRawData: string | null,
  serializedData?: string
): Promise<{ saved: boolean; updatedAt: string }> {
  const nowIso = new Date().toISOString();
  const str = serializedData ?? JSON.stringify(todos);
  if (expectedRawData === null) {
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)`
    )
      .bind(str)
      .run();
    return { saved: (res.meta.changes ?? 0) > 0, updatedAt: nowIso };
  }
  const res = await env.DB.prepare(
    `UPDATE todos SET data = ?, updated_at = CURRENT_TIMESTAMP WHERE key = 'all' AND data = ?`
  )
    .bind(str, expectedRawData)
    .run();
  return { saved: (res.meta.changes ?? 0) > 0, updatedAt: nowIso };
}

/**
 * Shared CAS retry helper for atomic read-modify-write updates on the JSON todos blob.
 * Eliminates lost updates when concurrent web edits, AI parses, or Classroom syncs overlap.
 */
export async function mutateTodosWithCas<T>(
  env: WorkerEnv,
  mutateFn: (currentTodos: TodoStore) => {
    readonly nextTodos: TodoStore;
    readonly changed: boolean;
    readonly result: T;
  },
  maxAttempts = 5
): Promise<{ saved: boolean; updatedAt: string | null; result: T }> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const snapshot = await getAllTodosWithMeta(env);
    const { nextTodos, changed, result } = mutateFn(snapshot.todos);
    if (!changed) {
      return { saved: false, updatedAt: snapshot.updatedAt, result };
    }
    const saveRes = await saveAllTodosIfUnchanged(env, nextTodos, snapshot.rawData);
    if (saveRes.saved) {
      return { saved: true, updatedAt: saveRes.updatedAt, result };
    }
  }
  throw new Error('課表同時更新衝突，請稍後再試');
}

// ---------------------------------------------------------------------------
// Users & Admin
// ---------------------------------------------------------------------------

interface RawUserRow {
  user_id: string;
  display_name: string | null;
  seat_number: number | null;
  picture_url: string | null;
  is_admin: number;
  is_env_admin: number;
  last_seen: string | null;
  created_at: string | null;
}

export interface UserLookup {
  readonly userId: string;
  readonly displayName: string | null;
  readonly seatNumber: number | null;
  readonly pictureUrl: string | null;
  readonly isAdmin: boolean;
  readonly isEnvAdmin: boolean;
  readonly lastSeen: string | null;
  readonly createdAt: string | null;
}

function mapUserRow(r: RawUserRow): UserLookup {
  return {
    userId: r.user_id,
    displayName: r.display_name ?? null,
    seatNumber: r.seat_number ?? null,
    pictureUrl: r.picture_url ?? null,
    isAdmin: Number(r.is_admin) === 1 || Number(r.is_env_admin) === 1,
    isEnvAdmin: Number(r.is_env_admin) === 1,
    lastSeen: r.last_seen ?? null,
    createdAt: r.created_at ?? null,
  };
}

function parseSqlTimestampMs(ts: string | null | undefined): number | null {
  if (!ts) return null;
  const trimmed = ts.trim();
  if (!trimmed) return null;
  // SQLite CURRENT_TIMESTAMP produces "YYYY-MM-DD HH:MM:SS" in UTC
  const normalized = trimmed.includes('T') ? trimmed : `${trimmed.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

export async function getUser(env: WorkerEnv, userId: string): Promise<UserLookup | null> {
  const uid = userId.trim();
  if (!uid) return null;
  const row = await env.DB.prepare(
    'SELECT user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen, created_at FROM users WHERE user_id = ?'
  )
    .bind(uid)
    .first<RawUserRow>();
  return row ? mapUserRow(row) : null;
}

export async function isUserAdmin(
  env: WorkerEnv,
  userId: string,
  lineVerified: boolean
): Promise<boolean> {
  if (!lineVerified) return false;
  const uid = userId.trim();
  if (!uid) return false;
  if (getEnvAdminUserIds(env).includes(uid)) return true;
  const row = await env.DB.prepare('SELECT 1 AS found FROM admin_users WHERE user_id = ?')
    .bind(uid)
    .first<{ found: number }>();
  return Boolean(row);
}

/** System/automated pseudo-accounts that must never appear in member lists or leaderboards. */
export const SYSTEM_AUTHOR_IDS: ReadonlySet<string> = new Set(['google_classroom']);

export function isSystemAuthorId(userId: string | null | undefined): boolean {
  return Boolean(userId && SYSTEM_AUTHOR_IDS.has(userId.trim()));
}

/**
 * Records or updates a user with hourly write-throttling on `last_seen`.
 * Profile fields (displayName, pictureUrl, seatNumber, admin flags) always persist immediately when changed,
 * while pure heartbeat/session touches skip the D1 write if `last_seen` is < 1 hour old.
 */
export async function recordUser(
  env: WorkerEnv,
  params: {
    userId: string;
    displayName?: string | null;
    pictureUrl?: string | null;
    seatNumber?: number | null;
    explicitSeatUpdate?: boolean;
    nowMs?: number;
  }
): Promise<boolean> {
  const uid = params.userId.trim();
  if (!uid) return false;
  if (uid.startsWith('admin_') || isSystemAuthorId(uid)) return true;

  const isEnvAdmin = getEnvAdminUserIds(env).includes(uid) ? 1 : 0;
  const dbAdminRow = await env.DB.prepare('SELECT 1 AS found FROM admin_users WHERE user_id = ?')
    .bind(uid)
    .first<{ found: number }>();
  const dbAdmin = dbAdminRow ? 1 : 0;

  const cleanName = (params.displayName ?? '').trim();
  const cleanPic = (params.pictureUrl ?? '').trim();
  const parsedSeat =
    params.seatNumber !== undefined && params.seatNumber !== null
      ? Math.trunc(params.seatNumber)
      : null;
  if (parsedSeat !== null && (parsedSeat < SEAT_MIN || parsedSeat > SEAT_MAX)) {
    return false;
  }

  const existing = await env.DB.prepare(
    'SELECT display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen FROM users WHERE user_id = ?'
  )
    .bind(uid)
    .first<RawUserRow>();

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!existing) {
    await env.DB.prepare(
      `INSERT INTO users (user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(uid, cleanName, parsedSeat, cleanPic, dbAdmin, isEnvAdmin, nowIso)
      .run();
    return true;
  }

  const nextName = cleanName || existing.display_name || '';
  const nextPic = cleanPic || existing.picture_url || '';
  const nextSeat = params.explicitSeatUpdate
    ? parsedSeat
    : parsedSeat !== null
      ? parsedSeat
      : existing.seat_number;

  const leaderboardFieldsChanged =
    nextName !== (existing.display_name ?? '') ||
    nextSeat !== (existing.seat_number ?? null);

  const profileUnchanged =
    !leaderboardFieldsChanged &&
    nextPic === (existing.picture_url ?? '') &&
    dbAdmin === Number(existing.is_admin) &&
    isEnvAdmin === Number(existing.is_env_admin);

  const lastSeenMs = parseSqlTimestampMs(existing.last_seen);
  if (profileUnchanged && lastSeenMs !== null && nowMs - lastSeenMs < LAST_SEEN_THROTTLE_MS) {
    // Hourly throttle: skip redundant D1 write when only last_seen would change
    return true;
  }

  await env.DB.prepare(
    `UPDATE users SET
      display_name = ?,
      seat_number = ?,
      picture_url = ?,
      is_admin = ?,
      is_env_admin = ?,
      last_seen = ?
     WHERE user_id = ?`
  )
    .bind(nextName, nextSeat, nextPic, dbAdmin, isEnvAdmin, nowIso, uid)
    .run();

  if (leaderboardFieldsChanged) {
    await invalidateLeaderboardCache().catch(() => undefined);
  }

  return true;
}

/**
 * Gives a member the seat number they chose, unless another member has it. The check and the
 * write are one statement, so two members choosing the same number at once cannot both get it.
 */
export async function claimSeat(env: WorkerEnv, userId: string, seatNumber: number): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE users SET seat_number = ?1
     WHERE user_id = ?2
       AND (seat_number = ?1 OR NOT EXISTS (SELECT 1 FROM users WHERE seat_number = ?1 AND user_id <> ?2))`
  )
    .bind(seatNumber, userId)
    .run();
  const changed = result.meta.changes > 0;
  if (changed) {
    await invalidateLeaderboardCache().catch(() => undefined);
  }
  return changed;
}

/** Whether a visit is worth writing down: at most once an hour. */
export function lastSeenIsOld(lastSeen: string | null, nowMs = Date.now()): boolean {
  const lastSeenMs = parseSqlTimestampMs(lastSeen);
  return lastSeenMs === null || nowMs - lastSeenMs >= LAST_SEEN_THROTTLE_MS;
}

export async function touchUserLastSeen(
  env: WorkerEnv,
  userId: string,
  nowMs = Date.now()
): Promise<boolean> {
  const uid = userId.trim();
  if (!uid || uid.startsWith('admin_') || isSystemAuthorId(uid)) return false;
  const row = await env.DB.prepare('SELECT last_seen FROM users WHERE user_id = ?')
    .bind(uid)
    .first<{ last_seen: string | null }>();
  if (!row) return false;
  if (!lastSeenIsOld(row.last_seen, nowMs)) return false;
  await env.DB.prepare('UPDATE users SET last_seen = ? WHERE user_id = ?')
    .bind(new Date(nowMs).toISOString(), uid)
    .run();
  return true;
}

export async function listUsers(env: WorkerEnv): Promise<UserRecord[]> {
  const res = await env.DB.prepare(
    `SELECT user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen, created_at
     FROM users
     ORDER BY is_admin DESC, is_env_admin DESC, last_seen DESC`
  ).all<RawUserRow>();

  const envAdmins = getEnvAdminUserIds(env);
  const envAdminSet = new Set(envAdmins);
  const rows: UserRecord[] = (res.results ?? [])
    .filter((r) => !isSystemAuthorId(r.user_id))
    .map((r) => ({
      user_id: r.user_id,
      display_name: r.display_name ?? null,
      seat_number: r.seat_number ?? null,
      picture_url: r.picture_url ?? null,
      is_admin: Number(r.is_admin) === 1 || envAdminSet.has(r.user_id),
      is_env_admin: Number(r.is_env_admin) === 1 || envAdminSet.has(r.user_id),
      last_seen: r.last_seen ?? null,
      created_at: r.created_at ?? null,
    }));

  const known = new Set(rows.map((r) => r.user_id));
  for (const id of envAdmins) {
    if (!known.has(id) && !isSystemAuthorId(id)) {
      rows.push({
        user_id: id,
        display_name: '管理員 (環境變數)',
        seat_number: null,
        picture_url: null,
        is_admin: true,
        is_env_admin: true,
        last_seen: null,
        created_at: null,
      });
    }
  }

  rows.sort((a, b) => {
    const rankA = a.is_admin || a.is_env_admin ? 0 : 1;
    const rankB = b.is_admin || b.is_env_admin ? 0 : 1;
    if (rankA !== rankB) return rankA - rankB;
    return String(b.last_seen ?? '').localeCompare(String(a.last_seen ?? ''));
  });

  return rows;
}

export async function setUserAdmin(
  env: WorkerEnv,
  userId: string,
  isAdmin: boolean
): Promise<{ success: boolean; envLocked?: boolean; error?: string }> {
  const uid = userId.trim();
  if (!uid) return { success: false, error: '缺少 userId' };
  if (getEnvAdminUserIds(env).includes(uid)) {
    return {
      success: false,
      envLocked: true,
      error: '此帳號由 ADMIN_USER_IDS 環境變數管理，無法在後台變更',
    };
  }

  if (isAdmin) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO admin_users (user_id, user_name) VALUES (?, '')
         ON CONFLICT(user_id) DO UPDATE SET user_name = excluded.user_name`
      ).bind(uid),
      env.DB.prepare('UPDATE users SET is_admin = 1 WHERE user_id = ?').bind(uid),
      capSessions(env, uid),
    ]);
  } else {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM admin_users WHERE user_id = ?').bind(uid),
      env.DB.prepare('UPDATE users SET is_admin = 0 WHERE user_id = ?').bind(uid),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid),
    ]);
  }
  return { success: true };
}

export async function updateUserProfileByAdmin(
  env: WorkerEnv,
  userId: string,
  updates: { displayName?: string | undefined; seatNumber?: number | null | undefined }
): Promise<{ success: boolean; code?: 'SEAT_TAKEN'; error?: string }> {
  const uid = userId.trim();
  if (!uid) return { success: false, error: '缺少 userId' };

  const existing = await getUser(env, uid);
  const nextName =
    updates.displayName !== undefined
      ? updates.displayName.trim()
      : (existing?.displayName ?? '班級成員');
  if (!nextName) {
    return { success: false, error: '使用者名稱不可為空' };
  }

  let nextSeat = existing?.seatNumber ?? null;
  if (updates.seatNumber !== undefined) {
    if (updates.seatNumber === null) {
      nextSeat = null;
    } else {
      const seat = Math.trunc(updates.seatNumber);
      if (seat < SEAT_MIN || seat > SEAT_MAX) {
        return { success: false, error: `座號必須為 ${SEAT_MIN} 至 ${SEAT_MAX} 之間的數字` };
      }
      nextSeat = seat;
    }
  }

  const seatChangingToNumber =
    updates.seatNumber !== undefined &&
    nextSeat !== null &&
    (existing === null || nextSeat !== existing.seatNumber);

  if (seatChangingToNumber && nextSeat !== null) {
    const allUsers = await listUsers(env);
    const conflict = allUsers.find((u) => u.user_id !== uid && u.seat_number === nextSeat);
    if (conflict) {
      const ownerLabel = conflict.display_name?.trim() || '其他成員';
      return {
        success: false,
        code: 'SEAT_TAKEN',
        error: `${nextSeat} 號已經是 ${ownerLabel} 的座號，請先更改對方座號再設定`,
      };
    }

    // Upsert the user row without assigning the new seat yet, then claim atomically
    // so concurrent requests cannot create duplicate seat numbers.
    const preserveSeat = existing?.seatNumber ?? null;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (user_id, display_name, seat_number, last_seen)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET
           display_name = excluded.display_name,
           seat_number = excluded.seat_number`
      ).bind(uid, nextName, preserveSeat),
      env.DB.prepare('UPDATE sessions SET display_name = ? WHERE user_id = ?').bind(nextName, uid),
    ]);

    const claimed = await claimSeat(env, uid, nextSeat);
    if (!claimed) {
      return {
        success: false,
        code: 'SEAT_TAKEN',
        error: `${nextSeat} 號已經有人用了，請先更改對方座號再設定`,
      };
    }
    await invalidateLeaderboardCache().catch(() => undefined);
    return { success: true };
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (user_id, display_name, seat_number, last_seen)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET
         display_name = excluded.display_name,
         seat_number = excluded.seat_number`
    ).bind(uid, nextName, nextSeat),
    env.DB.prepare('UPDATE sessions SET display_name = ? WHERE user_id = ?').bind(nextName, uid),
  ]);

  await invalidateLeaderboardCache().catch(() => undefined);
  return { success: true };
}

export async function deleteUserByAdmin(
  env: WorkerEnv,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const uid = userId.trim();
  if (!uid) return { success: false, error: '缺少 userId' };
  if (getEnvAdminUserIds(env).includes(uid)) {
    return { success: false, error: '此帳號為環境變數指定之管理員，無法刪除' };
  }

  await env.DB.batch([
    env.DB.prepare('DELETE FROM users WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM admin_users WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid),
  ]);
  return { success: true };
}

export async function claimAdminUser(
  env: WorkerEnv,
  userId: string
): Promise<{ alreadyAdmin: boolean }> {
  const existing = await env.DB.prepare('SELECT 1 AS found FROM admin_users WHERE user_id = ?')
    .bind(userId)
    .first<{ found: number }>();
  if (existing) {
    return { alreadyAdmin: true };
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO admin_users (user_id, user_name) VALUES (?, '')
       ON CONFLICT(user_id) DO UPDATE SET user_name = excluded.user_name`
    ).bind(userId),
    env.DB.prepare('UPDATE users SET is_admin = 1 WHERE user_id = ?').bind(userId),
    capSessions(env, userId),
  ]);
  return { alreadyAdmin: false };
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Someone who can change the whole class: a week. */
export const SESSION_TTL_MS = 7 * DAY_MS;
/** A classmate: a month without opening Morrow. Leaving the class group still ends it at once. */
export const MEMBER_SESSION_TTL_MS = 30 * DAY_MS;

export interface SessionRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly is_admin: number;
  readonly expires_at: number;
  readonly seat_number: number | null;
  readonly picture_url: string | null;
  readonly is_env_admin: number | null;
  readonly last_seen: string | null;
  readonly is_db_admin: number;
  readonly is_group_member: number;
}

export async function createSessionRecord(
  env: WorkerEnv,
  params: {
    token: string;
    userId: string;
    displayName: string;
    isAdmin: boolean;
    expiresAt: number;
  }
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO sessions (token, user_id, display_name, is_admin, expires_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET
       expires_at = excluded.expires_at,
       is_admin = excluded.is_admin`
  )
    .bind(
      params.token,
      params.userId,
      params.displayName,
      params.isAdmin ? 1 : 0,
      params.expiresAt
    )
    .run();
}

export async function getSessionRecord(
  env: WorkerEnv,
  token: string,
  groupId = ''
): Promise<SessionRow | null> {
  const gid = groupId.trim();
  return env.DB.prepare(
    `SELECT s.user_id,
            COALESCE(NULLIF(u.display_name, ''), s.display_name) AS display_name,
            s.is_admin,
            s.expires_at,
            u.seat_number,
            u.picture_url,
            u.is_env_admin,
            u.last_seen,
            CASE WHEN a.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_db_admin,
            CASE WHEN m.is_active = 1 THEN 1 ELSE 0 END AS is_group_member
     FROM sessions s
     LEFT JOIN users u ON s.user_id = u.user_id
     LEFT JOIN admin_users a ON s.user_id = a.user_id
     LEFT JOIN line_group_members m ON m.group_id = ? AND m.user_id = s.user_id
     WHERE s.token = ?`
  )
    .bind(gid, token)
    .first<SessionRow>();
}

/** Moves the end of a session that still exists; false when it is gone. */
export async function setSessionExpiry(env: WorkerEnv, token: string, expiresAt: number): Promise<boolean> {
  const res = await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').bind(expiresAt, token).run();
  return (res.meta.changes ?? 0) > 0;
}

/** A new administrator's sign-ins on every device end within an administrator's time. A day less, so the next visit renews the cookie too. */
function capSessions(env: WorkerEnv, userId: string) {
  return env.DB.prepare('UPDATE sessions SET expires_at = MIN(expires_at, ?) WHERE user_id = ?')
    .bind(Date.now() + SESSION_TTL_MS - DAY_MS, userId);
}

export async function deleteSessionRecord(env: WorkerEnv, token: string): Promise<void> {
  await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
}

export async function cleanupExpiredSessions(env: WorkerEnv, nowMs = Date.now()): Promise<number> {
  const res = await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(nowMs).run();
  return res.meta.changes ?? 0;
}

// ---------------------------------------------------------------------------
// Contributions & Leaderboard
// ---------------------------------------------------------------------------

const SEAT_PREFIX_RE = new RegExp('^\\d{1,3}\\s*號\\s*');

function cleanContributorName(name: string): string {
  const raw = name.trim().replace(SEAT_PREFIX_RE, '');
  return raw.slice(0, 30) || '班級成員';
}

export function makeContributionTaskKey(item: TodoItem): string {
  const author = item.author;
  const uid = String(author?.userId ?? '').trim();
  const createdAt = String(item.createdAt ?? '');
  const text = String(item.text ?? '');
  const category = String(item.category ?? 'other');
  return `${uid}|${createdAt}|${text}|${category}`;
}

export async function recordContributions(
  env: WorkerEnv,
  items: readonly TodoItem[]
): Promise<{ inserted: number; total: number }> {
  const withUid = items.filter((t) => {
    const uid = t.author?.userId?.trim();
    return Boolean(uid) && !isSystemAuthorId(uid);
  });
  if (withUid.length === 0) return { inserted: 0, total: 0 };

  const batchSeen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];

  for (const item of withUid) {
    const key = makeContributionTaskKey(item);
    if (batchSeen.has(key)) continue;
    batchSeen.add(key);

    const author = item.author!;
    const uid = String(author.userId).trim();
    const displayName = cleanContributorName(author.displayName ?? author.name ?? '班級成員');
    const seatNumber =
      author.seatNumber !== undefined && author.seatNumber !== null
        ? Math.trunc(author.seatNumber)
        : null;
    const category = item.category ?? 'other';
    const points = pointsForCategory(category);
    const createdAtMs = item.createdAt ? Date.parse(item.createdAt) : Number.NaN;
    const contributedAt = Number.isNaN(createdAtMs)
      ? new Date().toISOString()
      : new Date(createdAtMs).toISOString();

    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO contributions (user_id, display_name, seat_number, category, points, task_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(uid, displayName, seatNumber, category, points, key, contributedAt)
    );
  }

  let inserted = 0;
  if (stmts.length > 0) {
    // D1 batch limit safety: chunk in batches of 50; rely on UNIQUE(task_key) + INSERT OR IGNORE
    // instead of scanning the entire contributions table on every save.
    for (let i = 0; i < stmts.length; i += 50) {
      const results = await env.DB.batch(stmts.slice(i, i + 50));
      for (const res of results) {
        inserted += Number(res.meta?.changes ?? 0);
      }
    }
  }

  if (inserted > 0) {
    await invalidateLeaderboardCache().catch(() => undefined);
  }

  return { inserted, total: withUid.length };
}

export async function revokeContributions(
  env: WorkerEnv,
  items: readonly TodoItem[]
): Promise<{ removed: number; total: number }> {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = makeContributionTaskKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  if (keys.length === 0) return { removed: 0, total: 0 };

  let removed = 0;
  for (let i = 0; i < keys.length; i += 50) {
    const chunk = keys.slice(i, i + 50);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await env.DB.prepare(
      `DELETE FROM contributions WHERE task_key IN (${placeholders})`
    )
      .bind(...chunk)
      .run();
    removed += res.meta.changes ?? 0;
  }

  if (removed > 0) {
    await invalidateLeaderboardCache().catch(() => undefined);
  }

  return { removed, total: keys.length };
}

export function getCurrentTaipeiWeekBounds(now = new Date()): {
  weekStartUtc: string;
  weekEndUtc: string;
  weekNumber: number;
} {
  const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
  const parts = getTaipeiNowParts(now);
  const diffToMonday = parts.dayOfWeek === 0 ? -6 : 1 - parts.dayOfWeek;
  const mondayTwMs =
    Date.UTC(parts.year, parts.month - 1, parts.day) + diffToMonday * 86_400_000;
  const weekStartUtc = new Date(mondayTwMs - TAIPEI_OFFSET_MS).toISOString();
  const weekEndUtc = new Date(mondayTwMs + 7 * 86_400_000 - TAIPEI_OFFSET_MS).toISOString();
  const mondayDateStr = new Date(mondayTwMs).toISOString().slice(0, 10);
  return {
    weekStartUtc,
    weekEndUtc,
    weekNumber: Math.max(1, weekOf(mondayDateStr)),
  };
}

interface RawRankRow {
  userid: string;
  displayname: string | null;
  seatnumber: number | null;
  points: number;
  taskcount: number;
  exam_count: number;
  homework_count: number;
  bring_count: number;
  other_count: number;
}

export async function queryLeaderboard(
  env: WorkerEnv,
  period: 'week' | 'all',
  now = new Date()
): Promise<LeaderboardEntry[]> {
  let whereSql = "WHERE c.user_id != 'google_classroom'";
  const bindings: string[] = [];
  if (period === 'week') {
    const bounds = getCurrentTaipeiWeekBounds(now);
    whereSql = "WHERE c.created_at >= ? AND c.created_at < ? AND c.user_id != 'google_classroom'";
    bindings.push(bounds.weekStartUtc, bounds.weekEndUtc);
  }

  const sql = `
    SELECT
      c.user_id AS userid,
      COALESCE(
        NULLIF(u.display_name, ''),
        NULLIF((
          SELECT c2.display_name FROM contributions c2
          WHERE c2.user_id = c.user_id AND c2.display_name IS NOT NULL AND c2.display_name != ''
          ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1
        ), ''),
        '班級成員'
      ) AS displayname,
      CASE
        WHEN u.user_id IS NOT NULL THEN u.seat_number
        ELSE (
          SELECT c2.seat_number FROM contributions c2
          WHERE c2.user_id = c.user_id AND c2.seat_number IS NOT NULL
          ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1
        )
      END AS seatnumber,
      SUM(c.points) AS points,
      COUNT(*) AS taskcount,
      SUM(CASE WHEN c.category = 'exam' THEN 1 ELSE 0 END) AS exam_count,
      SUM(CASE WHEN c.category = 'homework' THEN 1 ELSE 0 END) AS homework_count,
      SUM(CASE WHEN c.category = 'bring' THEN 1 ELSE 0 END) AS bring_count,
      SUM(CASE WHEN c.category NOT IN ('exam', 'homework', 'bring') THEN 1 ELSE 0 END) AS other_count
    FROM contributions c
    LEFT JOIN users u ON u.user_id = c.user_id
    ${whereSql}
    GROUP BY c.user_id
    ORDER BY points DESC, taskcount DESC, c.user_id ASC
  `;

  const stmt = bindings.length > 0 ? env.DB.prepare(sql).bind(...bindings) : env.DB.prepare(sql);
  const res = await stmt.all<RawRankRow>();
  return (res.results ?? [])
    .filter((r) => !isSystemAuthorId(r.userid))
    .map((r, idx) => ({
      rank: idx + 1,
      userId: String(r.userid ?? ''),
      displayName: cleanContributorName(r.displayname ?? '班級成員'),
      seatNumber:
        r.seatnumber !== undefined && r.seatnumber !== null ? Math.trunc(r.seatnumber) : null,
      points: Number(r.points) || 0,
      count: Number(r.taskcount) || 0,
      examCount: Number(r.exam_count) || 0,
      homeworkCount: Number(r.homework_count) || 0,
      bringCount: Number(r.bring_count) || 0,
      otherCount: Number(r.other_count) || 0,
    }));
}

// ---------------------------------------------------------------------------
// LINE Groups & Push Logs
// ---------------------------------------------------------------------------

export async function upsertLineGroup(
  env: WorkerEnv,
  groupId: string,
  groupName: string | null = null,
  pictureUrl: string | null = null
): Promise<void> {
  if (!groupId.trim()) return;
  await env.DB.prepare(
    `INSERT INTO line_groups (group_id, group_name, picture_url, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(group_id) DO UPDATE SET
       group_name = COALESCE(excluded.group_name, line_groups.group_name),
       picture_url = COALESCE(excluded.picture_url, line_groups.picture_url),
       updated_at = CURRENT_TIMESTAMP`
  )
    .bind(groupId.trim(), groupName, pictureUrl)
    .run();
}

export async function listLineGroups(env: WorkerEnv): Promise<LineGroup[]> {
  const res = await env.DB.prepare(
    'SELECT group_id, group_name, picture_url, created_at, updated_at FROM line_groups ORDER BY updated_at DESC'
  ).all<{
    group_id: string;
    group_name: string | null;
    picture_url: string | null;
    created_at: string;
    updated_at: string;
  }>();
  return (res.results ?? []).map((r) => ({
    group_id: r.group_id,
    group_name: r.group_name ?? null,
    picture_url: r.picture_url ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

export interface LineGroupMemberInput {
  readonly displayName?: string | null;
  readonly pictureUrl?: string | null;
}

/** Marks a LINE user as an active member of the observed class group. */
export async function upsertLineGroupMember(
  env: WorkerEnv,
  groupId: string,
  userId: string,
  profile: LineGroupMemberInput = {}
): Promise<void> {
  const gid = groupId.trim();
  const uid = userId.trim();
  if (!gid || !uid) return;
  await env.DB.prepare(
    `INSERT INTO line_group_members
       (group_id, user_id, display_name, picture_url, is_active, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT(group_id, user_id) DO UPDATE SET
       display_name = COALESCE(excluded.display_name, line_group_members.display_name),
       picture_url = COALESCE(excluded.picture_url, line_group_members.picture_url),
       is_active = 1,
       last_seen_at = CURRENT_TIMESTAMP`
  )
    .bind(gid, uid, profile.displayName || null, profile.pictureUrl || null)
    .run();
}

/** Marks a LINE user as no longer a member of the class group. */
export async function markLineGroupMemberLeft(
  env: WorkerEnv,
  groupId: string,
  userId: string
): Promise<void> {
  const gid = groupId.trim();
  const uid = userId.trim();
  if (!gid || !uid) return;
  await env.DB.prepare(
    `UPDATE line_group_members
     SET is_active = 0, last_seen_at = CURRENT_TIMESTAMP
     WHERE group_id = ? AND user_id = ?`
  )
    .bind(gid, uid)
    .run();
}

export async function isActiveGroupMember(
  env: WorkerEnv,
  groupId: string,
  userId: string
): Promise<boolean> {
  const gid = groupId.trim();
  const uid = userId.trim();
  if (!gid || !uid) return false;
  const row = await env.DB.prepare(
    `SELECT 1 AS found FROM line_group_members
     WHERE group_id = ? AND user_id = ? AND is_active = 1`
  )
    .bind(gid, uid)
    .first<{ found: number }>();
  return Boolean(row);
}

export const MAX_LINE_GROUP_MESSAGES = 30;
const MAX_LINE_GROUP_MESSAGE_CHARS = 300;

export interface LineGroupMessageRow {
  id: number;
  group_id: string;
  sender_name: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: number;
}

export async function recordLineGroupMessage(
  env: WorkerEnv,
  params: {
    groupId: string;
    senderName?: string;
    role?: 'user' | 'assistant';
    content: string;
    createdAt?: number;
  }
): Promise<void> {
  const gid = params.groupId.trim();
  const content = params.content.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_GROUP_MESSAGE_CHARS);
  if (!gid || !content) return;
  const role: 'user' | 'assistant' = params.role === 'assistant' ? 'assistant' : 'user';
  const senderName = (params.senderName ?? (role === 'assistant' ? 'Mo' : '同學'))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || (role === 'assistant' ? 'Mo' : '同學');
  const createdAt = typeof params.createdAt === 'number' && Number.isFinite(params.createdAt)
    ? Math.trunc(params.createdAt)
    : Date.now();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO line_group_messages (group_id, sender_name, role, content, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(gid, senderName, role, content, createdAt),
    env.DB.prepare(
      `DELETE FROM line_group_messages
       WHERE group_id = ?
         AND id NOT IN (
           SELECT id FROM line_group_messages
           WHERE group_id = ?
           ORDER BY id DESC
           LIMIT ?
         )`
    ).bind(gid, gid, MAX_LINE_GROUP_MESSAGES),
  ]);
}

export async function listRecentLineGroupMessages(
  env: WorkerEnv,
  groupId: string,
  limit = MAX_LINE_GROUP_MESSAGES
): Promise<LineGroupMessageRow[]> {
  const gid = groupId.trim();
  if (!gid) return [];
  const cap = Math.max(1, Math.min(MAX_LINE_GROUP_MESSAGES, Math.trunc(limit)));
  const res = await env.DB.prepare(
    `SELECT id, group_id, sender_name, role, content, created_at
     FROM line_group_messages
     WHERE group_id = ?
     ORDER BY id DESC
     LIMIT ?`
  )
    .bind(gid, cap)
    .all<LineGroupMessageRow>();
  return (res.results ?? []).reverse();
}

export function formatLineGroupHistoryForAi(messages: readonly LineGroupMessageRow[]): string {
  if (messages.length === 0) return '';
  return messages
    .map((m) => {
      const t = new Date(m.created_at + 8 * 3600_000);
      const mm = String(t.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(t.getUTCDate()).padStart(2, '0');
      const hh = String(t.getUTCHours()).padStart(2, '0');
      const mi = String(t.getUTCMinutes()).padStart(2, '0');
      const speaker = m.role === 'assistant' ? 'Mo' : m.sender_name || '同學';
      const safeContent = m.content.replace(/<\/?group_chat_history>/gi, '').trim();
      return `[${mm}/${dd} ${hh}:${mi}] ${speaker}：${safeContent}`;
    })
    .join('\n');
}

/**
 * Revokes every session belonging to a LINE user who left the class group or
 * was verified as no longer a member, and strips database-managed admin rights.
 * Environment-managed admins (ADMIN_USER_IDS) keep their sessions and rights.
 */
export async function revokeStudentSessionsForUser(
  env: WorkerEnv,
  userId: string
): Promise<number> {
  const uid = userId.trim();
  if (!uid || uid.startsWith('admin_')) return 0;
  if (getEnvAdminUserIds(env).includes(uid)) return 0;
  const results = await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM admin_users WHERE user_id = ?').bind(uid),
    env.DB.prepare('UPDATE users SET is_admin = 0 WHERE user_id = ?').bind(uid),
  ]);
  return results[0]?.meta.changes ?? 0;
}

export async function recordLinePushLog(
  env: WorkerEnv,
  params: {
    targetId?: string | null;
    messageType?: string;
    status?: 'success' | 'failed';
    errorMessage?: string | null;
  }
): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO line_push_logs (target_id, message_type, status, error_message) VALUES (?, ?, ?, ?)'
  )
    .bind(
      params.targetId ?? '',
      params.messageType ?? 'push',
      params.status ?? 'success',
      params.errorMessage ? params.errorMessage.slice(0, 500) : null
    )
    .run();
}

export async function getMonthlyPushCount(env: WorkerEnv, now = new Date()): Promise<number> {
  // SQLite CURRENT_TIMESTAMP stores UTC as "YYYY-MM-DD HH:MM:SS" (space separator, not "T").
  // Convert Taipei 1st-of-month 00:00:00+08:00 into that exact UTC format so pushes on the
  // 1st of the month are never excluded by lexicographical comparison (' ' < 'T').
  const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
  const parts = getTaipeiNowParts(now);
  const monthStartUtcMs = Date.UTC(parts.year, parts.month - 1, 1) - TAIPEI_OFFSET_MS;
  const monthStartSql = new Date(monthStartUtcMs)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM line_push_logs WHERE status = 'success' AND message_type = 'push' AND created_at >= ?"
  )
    .bind(monthStartSql)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function cleanupOldPushLogs(
  env: WorkerEnv,
  retentionDays = 90,
  nowMs = Date.now()
): Promise<number> {
  const cutoffIso = new Date(nowMs - retentionDays * 86_400_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  const res = await env.DB.prepare('DELETE FROM line_push_logs WHERE created_at < ?')
    .bind(cutoffIso)
    .run();
  return res.meta.changes ?? 0;
}

export async function cleanupOldAuditLogs(
  env: WorkerEnv,
  retentionDays = 90,
  nowMs = Date.now()
): Promise<number> {
  const cutoffIso = new Date(nowMs - retentionDays * 86_400_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  const res = await env.DB.prepare('DELETE FROM audit_logs WHERE created_at < ?')
    .bind(cutoffIso)
    .run();
  return res.meta.changes ?? 0;
}

export async function cleanupExpiredClassroomKeys(
  env: WorkerEnv,
  retentionDays = 30,
  nowMs = Date.now()
): Promise<number> {
  const cutoffMs = nowMs - retentionDays * 86_400_000;
  const results = await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM classroom_access_keys WHERE revoked_at IS NOT NULL AND revoked_at < ?'
    ).bind(cutoffMs),
    env.DB.prepare('DELETE FROM classroom_access_keys WHERE expires_at < ?').bind(cutoffMs),
  ]);
  return Number(results[0]?.meta?.changes ?? 0) + Number(results[1]?.meta?.changes ?? 0);
}

// ---------------------------------------------------------------------------
// Pending Tasks (D1-backed ephemeral AI confirmations)
// ---------------------------------------------------------------------------

interface RawPendingTaskRow {
  id: string;
  tasks_json: string;
  raw_text: string;
  expires_at: number;
  created_at: string;
  created_by_user_id: string | null;
}

export async function createPendingTask(
  env: WorkerEnv,
  params: {
    id: string;
    tasks: PendingTaskRecord['tasks'];
    rawText: string;
    sourceGroupId?: string | null;
    createdByUserId?: string | null;
    ttlMs?: number;
    nowMs?: number;
  }
): Promise<PendingTaskRecord> {
  const nowMs = params.nowMs ?? Date.now();
  const expiresAt = nowMs + (params.ttlMs ?? 10 * 60 * 1000);
  const createdAt = new Date(nowMs).toISOString();

  await env.DB.prepare(
    `INSERT INTO pending_tasks (id, tasks_json, raw_text, source_group_id, created_by_user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      params.id,
      JSON.stringify(params.tasks),
      params.rawText,
      params.sourceGroupId ?? null,
      params.createdByUserId ?? null,
      expiresAt,
      createdAt
    )
    .run();

  return {
    id: params.id,
    tasks: params.tasks,
    rawText: params.rawText,
    createdAt,
    expiresAt,
    createdByUserId: params.createdByUserId ?? null,
  };
}

export async function getPendingTask(
  env: WorkerEnv,
  id: string,
  nowMs = Date.now()
): Promise<PendingTaskRecord | null> {
  const row = await env.DB.prepare(
    'SELECT id, tasks_json, raw_text, expires_at, created_at, created_by_user_id FROM pending_tasks WHERE id = ?'
  )
    .bind(id)
    .first<RawPendingTaskRow>();
  if (!row) return null;
  if (nowMs > Number(row.expires_at)) {
    await env.DB.prepare('DELETE FROM pending_tasks WHERE id = ?').bind(id).run();
    return null;
  }
  try {
    const tasks = JSON.parse(row.tasks_json) as PendingTaskRecord['tasks'];
    return {
      id: row.id,
      tasks: Array.isArray(tasks) ? tasks : [],
      rawText: row.raw_text,
      createdAt: row.created_at,
      expiresAt: Number(row.expires_at),
      createdByUserId: row.created_by_user_id ?? null,
    };
  } catch {
    return null;
  }
}

export async function deletePendingTask(env: WorkerEnv, id: string): Promise<boolean> {
  const res = await env.DB.prepare('DELETE FROM pending_tasks WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function cleanupExpiredPendingTasks(
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<number> {
  const res = await env.DB.prepare('DELETE FROM pending_tasks WHERE expires_at < ?')
    .bind(nowMs)
    .run();
  return res.meta.changes ?? 0;
}
