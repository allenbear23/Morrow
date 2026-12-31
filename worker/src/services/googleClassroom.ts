// Google Classroom Data API (v1) OAuth 2.0 integration, encrypted token storage,
// scheduled coursework/announcement sync into Morrow todos, and AI Q&A context builder.

import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  acquireSettingLease,
  consumeSettingIfEquals,
  getAllTodos,
  getSetting,
  mutateTodosWithCas,
  releaseSettingLease,
  setSetting,
} from '../db/repositories.ts';
import {
  clearGoogleClassroomAuth,
  getGoogleClassroomAuth,
  isStaleClassroomItem,
  listGoogleClassroomCourses,
  listRecentGoogleClassroomItems,
  listSyncedGoogleClassroomItems,
  listUnsyncedGoogleClassroomItems,
  markGoogleClassroomItemsSynced,
  pruneStaleGoogleClassroomItems,
  recordGoogleClassroomSyncStatus,
  saveGoogleClassroomAuth,
  updateGoogleClassroomTokens,
  upsertGoogleClassroomCourses,
  upsertGoogleClassroomItems,
  type GoogleClassroomItem,
  type GoogleClassroomSyncedTaskRecord,
} from '../db/googleClassroom.ts';
import { timingSafeEqualStrings } from '../security.ts';
import { parseTasksWithGemini, type TaskToAppend } from './aiParser.ts';
import { invalidateTodosCache } from './edgeCache.ts';
import { clampWeek, getTaipeiNowParts, isValidDateKey, weekOf } from '../../../shared/dates.ts';
import {
  DAY_NAMES,
  PERIOD_NAME,
  formatStoredTaskText,
  isPeriod,
  isSchoolDayNumber,
  subjectFor,
  type TodoCategory,
} from '../../../shared/school.ts';
import {
  isGoogleClassroomUrl,
  type TodoItem,
  type TodoSource,
  type TodoStore,
} from '../../../shared/contracts.ts';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CLASSROOM_API_BASE = 'https://classroom.googleapis.com/v1';

export const GOOGLE_CLASSROOM_SCOPES = [
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/classroom.announcements.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

const OAUTH_STATE_TTL_MS = 10 * 60_000;
const OAUTH_NONCE_SETTING_KEY = 'google_classroom_oauth_nonce';
const SYNC_LOCK_SETTING_KEY = 'google_classroom_sync_lock';
const COURSE_CURSOR_SETTING_KEY = 'google_classroom_course_cursor';
const SYNC_LOCK_TTL_MS = 90_000;
// Bounded per-sync course batch keeps subrequests well below Cloudflare Workers' 50-subrequest limit.
const MAX_COURSES_PER_SYNC = 8;
const COURSE_FETCH_CONCURRENCY = 4;
const CLASSROOM_FETCH_TIMEOUT_MS = 10_000;
const MAX_AI_TASKS_PER_SYNC = 5;
const MAX_STORED_DESCRIPTION_CHARS = 6000;
const MAX_TODO_DETAIL_CHARS = 3500;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function getCryptoSecret(env: WorkerEnv): string {
  const secret =
    readEnvString(env, 'SESSION_SECRET') ||
    readEnvString(env, 'GOOGLE_OAUTH_CLIENT_SECRET') ||
    readEnvString(env, 'ADMIN_KEY');
  if (secret) return secret;
  throw new Error('伺服器尚未設定加密金鑰（SESSION_SECRET / GOOGLE_OAUTH_CLIENT_SECRET / ADMIN_KEY）');
}

async function deriveAesKey(env: WorkerEnv): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`google-classroom-aes:v1:${getCryptoSecret(env)}`)
  );
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

async function encryptToken(env: WorkerEnv, plaintext: string): Promise<string> {
  if (!plaintext) return '';
  const key = await deriveAesKey(env);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textEncoder.encode(plaintext))
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(cipher)}`;
}

async function decryptToken(env: WorkerEnv, encoded: string): Promise<string> {
  if (!encoded) return '';
  const parts = encoded.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
    throw new Error('無效的加密憑證格式');
  }
  const key = await deriveAesKey(env);
  const iv = base64UrlToBytes(parts[1]);
  const cipher = base64UrlToBytes(parts[2]);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    cipher as BufferSource
  );
  return textDecoder.decode(plain);
}

async function signState(env: WorkerEnv, payloadB64: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(`google-classroom-state:v1:${getCryptoSecret(env)}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadB64))
  );
  return bytesToBase64Url(sig);
}

async function hashOAuthNonce(env: WorkerEnv, nonce: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`google-classroom-nonce:v1:${getCryptoSecret(env)}:${nonce}`)
  );
  return bytesToBase64Url(new Uint8Array(digest));
}

export function isGoogleClassroomOAuthConfigured(env: WorkerEnv): boolean {
  return Boolean(
    readEnvString(env, 'GOOGLE_OAUTH_CLIENT_ID') &&
      readEnvString(env, 'GOOGLE_OAUTH_CLIENT_SECRET')
  );
}

export function getGoogleClassroomRedirectUri(env: WorkerEnv, requestUrl?: string): string {
  const configured = readEnvString(env, 'SITE_URL').replace(/\/+$/, '');
  if (configured) return `${configured}/api/admin/google-classroom/callback`;
  if (requestUrl) {
    const origin = new URL(requestUrl).origin.replace(/\/+$/, '');
    return `${origin}/api/admin/google-classroom/callback`;
  }
  return 'https://morrow.allenwesu.workers.dev/api/admin/google-classroom/callback';
}

export async function createGoogleOAuthState(env: WorkerEnv, adminUserId: string): Promise<string> {
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const nonce = bytesToBase64Url(nonceBytes);
  const nonceHash = await hashOAuthNonce(env, nonce);
  await setSetting(env, OAUTH_NONCE_SETTING_KEY, nonceHash);
  const payload = {
    uid: adminUserId,
    exp: Date.now() + OAUTH_STATE_TTL_MS,
    nonce,
  };
  const payloadB64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const sig = await signState(env, payloadB64);
  return `${payloadB64}.${sig}`;
}

export async function verifyGoogleOAuthState(
  env: WorkerEnv,
  state: string
): Promise<{ userId: string; nonce: string } | null> {
  const dot = state.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = state.slice(0, dot);
  const sig = state.slice(dot + 1);
  if (!payloadB64 || !sig) return null;
  const expected = await signState(env, payloadB64);
  if (!timingSafeEqualStrings(sig, expected)) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(base64UrlToBytes(payloadB64))) as {
      uid?: string;
      exp?: number;
      nonce?: string;
    };
    if (
      !parsed.uid ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now() ||
      typeof parsed.nonce !== 'string' ||
      !parsed.nonce
    ) {
      return null;
    }
    return { userId: parsed.uid, nonce: parsed.nonce };
  } catch {
    return null;
  }
}

export async function consumeGoogleOAuthNonce(env: WorkerEnv, nonce: string): Promise<boolean> {
  if (!nonce) return false;
  const nonceHash = await hashOAuthNonce(env, nonce);
  return consumeSettingIfEquals(env, OAUTH_NONCE_SETTING_KEY, nonceHash);
}

export async function buildGoogleClassroomAuthUrl(
  env: WorkerEnv,
  adminUserId: string,
  requestUrl?: string
): Promise<string> {
  const clientId = readEnvString(env, 'GOOGLE_OAUTH_CLIENT_ID');
  if (!clientId) {
    throw new Error('伺服器尚未設定 GOOGLE_OAUTH_CLIENT_ID');
  }
  const redirectUri = getGoogleClassroomRedirectUri(env, requestUrl);
  const state = await createGoogleOAuthState(env, adminUserId);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_CLASSROOM_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export async function exchangeGoogleClassroomCode(
  env: WorkerEnv,
  code: string,
  redirectUri: string
): Promise<{ accountEmail: string }> {
  const clientId = readEnvString(env, 'GOOGLE_OAUTH_CLIENT_ID');
  const clientSecret = readEnvString(env, 'GOOGLE_OAUTH_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error('伺服器尚未設定 GOOGLE_OAUTH_CLIENT_ID 或 GOOGLE_OAUTH_CLIENT_SECRET');
  }

  const form = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!tokenResp.ok) {
    const errText = await tokenResp.text().catch(() => '');
    throw new Error(`Google OAuth 授權碼交換失敗 (${tokenResp.status}): ${errText.slice(0, 180)}`);
  }

  const tokenData = (await tokenResp.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!tokenData.access_token) {
    throw new Error('Google 未回傳有效的 access_token');
  }

  let accountEmail = '';
  try {
    const userResp = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (userResp.ok) {
      const userJson = (await userResp.json()) as { email?: string };
      accountEmail = (userJson.email ?? '').trim();
    }
  } catch {
    // Email lookup is optional display metadata
  }

  const expiresInSec = Number(tokenData.expires_in ?? 3600);
  const tokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 60) * 1000;

  const [encAccess, encRefresh] = await Promise.all([
    encryptToken(env, tokenData.access_token),
    tokenData.refresh_token ? encryptToken(env, tokenData.refresh_token) : Promise.resolve(''),
  ]);

  await saveGoogleClassroomAuth(env, {
    accountEmail: accountEmail || 'Google 帳號',
    encryptedAccessToken: encAccess,
    encryptedRefreshToken: encRefresh,
    tokenExpiresAt,
    scope: tokenData.scope ?? GOOGLE_CLASSROOM_SCOPES.join(' '),
  });

  return { accountEmail: accountEmail || 'Google 帳號' };
}

export async function disconnectGoogleClassroom(env: WorkerEnv): Promise<void> {
  const auth = await getGoogleClassroomAuth(env);
  if (auth?.encrypted_refresh_token) {
    try {
      const refreshToken = await decryptToken(env, auth.encrypted_refresh_token);
      if (refreshToken) {
        await fetch(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(refreshToken)}`, {
          method: 'POST',
        }).catch(() => undefined);
      }
    } catch {
      // Best-effort revocation
    }
  }
  await clearGoogleClassroomAuth(env);
  // Clear cached courses and un-synced items so disconnecting/switching accounts
  // never leaves stale Classroom coursework or old course IDs behind (F25).
  await env.DB.batch([
    env.DB.prepare('DELETE FROM google_classroom_courses'),
    env.DB.prepare('DELETE FROM google_classroom_items WHERE synced_task_count = 0'),
  ]).catch(() => undefined);
  await setSetting(env, COURSE_CURSOR_SETTING_KEY, '0').catch(() => undefined);
}

async function getValidGoogleAccessToken(env: WorkerEnv): Promise<string> {
  const auth = await getGoogleClassroomAuth(env);
  if (!auth) {
    throw new Error('尚未連結 Google Classroom 帳號');
  }

  if (auth.encrypted_access_token && auth.token_expires_at > Date.now() + 120_000) {
    return decryptToken(env, auth.encrypted_access_token);
  }

  if (!auth.encrypted_refresh_token) {
    throw new Error('缺少 Google refresh_token，請重新連結 Google Classroom');
  }

  const clientId = readEnvString(env, 'GOOGLE_OAUTH_CLIENT_ID');
  const clientSecret = readEnvString(env, 'GOOGLE_OAUTH_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error('伺服器尚未設定 GOOGLE_OAUTH_CLIENT_ID 或 GOOGLE_OAUTH_CLIENT_SECRET');
  }

  const refreshToken = await decryptToken(env, auth.encrypted_refresh_token);
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Google 權杖續期失敗 (${resp.status})，請重新連結：${errText.slice(0, 140)}`);
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google 續期未回傳 access_token');
  }

  const expiresAt = Date.now() + Math.max(60, Number(data.expires_in ?? 3600) - 60) * 1000;
  const encAccess = await encryptToken(env, data.access_token);
  await updateGoogleClassroomTokens(env, encAccess, expiresAt);
  return data.access_token;
}

interface RawClassroomCourse {
  id?: string;
  name?: string;
  section?: string;
  descriptionHeading?: string;
  alternateLink?: string;
}

interface RawClassroomCourseWork {
  id?: string;
  title?: string;
  description?: string;
  alternateLink?: string;
  creationTime?: string;
  updateTime?: string;
  dueDate?: { year?: number; month?: number; day?: number };
  dueTime?: { hours?: number; minutes?: number };
}

interface RawClassroomAnnouncement {
  id?: string;
  text?: string;
  alternateLink?: string;
  creationTime?: string;
  updateTime?: string;
}

function formatDueInTaipei(
  dueDate?: { year?: number; month?: number; day?: number },
  dueTime?: { hours?: number; minutes?: number }
): { dueDate: string | null; dueTime: string | null } {
  if (!dueDate?.year || !dueDate?.month || !dueDate?.day) {
    return { dueDate: null, dueTime: null };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  // Proto3 JSON omits zero fields, so `00:00 UTC` (= `08:00 Asia/Taipei`) serializes as `{}`.
  if (dueTime !== undefined && dueTime !== null && typeof dueTime === 'object') {
    const utcMs = Date.UTC(
      dueDate.year,
      dueDate.month - 1,
      dueDate.day,
      Number(dueTime.hours ?? 0),
      Number(dueTime.minutes ?? 0)
    );
    const taipeiDate = new Date(utcMs + 8 * 3600 * 1000);
    return {
      dueDate: `${taipeiDate.getUTCFullYear()}-${pad(taipeiDate.getUTCMonth() + 1)}-${pad(taipeiDate.getUTCDate())}`,
      dueTime: `${pad(taipeiDate.getUTCHours())}:${pad(taipeiDate.getUTCMinutes())}`,
    };
  }
  return {
    dueDate: `${dueDate.year}-${pad(dueDate.month)}-${pad(dueDate.day)}`,
    dueTime: null,
  };
}

function cleanSnippet(raw: string, maxLen: number): string {
  return (raw || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanMultilineText(raw: string, maxLen: number): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen);
}

function deriveAnnouncementTitle(fullText: string): string {
  const firstLine = fullText.split('\n').find((line) => line.trim().length > 0) ?? fullText;
  const firstClause = firstLine.split(/[。！？]/)[0] ?? firstLine;
  return cleanSnippet(firstClause, 80) || cleanSnippet(firstLine, 80);
}

function buildTodoSourceFromItem(item: {
  itemKey: string;
  courseName: string;
  itemType: 'coursework' | 'announcement';
  title: string;
  alternateLink: string;
  dueDate: string | null;
  dueTime: string | null;
  publishedAt: string;
}): TodoSource {
  const link = item.alternateLink && isGoogleClassroomUrl(item.alternateLink) ? item.alternateLink : '';
  return {
    type: 'google_classroom',
    itemKey: item.itemKey,
    courseName: item.courseName,
    itemType: item.itemType,
    title: item.title.slice(0, 200),
    ...(link ? { link } : {}),
    ...(item.dueDate ? { dueDate: item.dueDate } : {}),
    ...(item.dueTime ? { dueTime: item.dueTime } : {}),
    ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
  };
}

function buildTodoDetailFromItem(item: { title: string; description: string }): string {
  const body = (item.description || '').trim();
  if (body) return body.slice(0, MAX_TODO_DETAIL_CHARS);
  return item.title.trim().slice(0, MAX_TODO_DETAIL_CHARS);
}

function parseSlotKeyMeta(slotKey: string): {
  week: number;
  period: number;
  dayOfWeek: number;
  dayName: string;
  periodName: string;
  subject: string;
} {
  const m = slotKey.match(/^w(\d+)_(\d+)-(\d+)$/);
  const week = m?.[1] ? parseInt(m[1], 10) : 1;
  const period = m?.[2] ? parseInt(m[2], 10) : 9;
  const dayOfWeek = m?.[3] ? parseInt(m[3], 10) : 1;
  const dayName = isSchoolDayNumber(dayOfWeek) ? DAY_NAMES[dayOfWeek] : `週${dayOfWeek}`;
  const periodName = isPeriod(period) ? PERIOD_NAME[period] : `第${period}節`;
  const subject =
    isSchoolDayNumber(dayOfWeek) && isPeriod(period) ? subjectFor(week, dayOfWeek, period).full : '';
  return { week, period, dayOfWeek, dayName, periodName, subject };
}

function todoSourceEquals(a: TodoSource | null | undefined, b: TodoSource): boolean {
  if (!a) return false;
  return (
    a.type === b.type &&
    (a.itemKey ?? '') === (b.itemKey ?? '') &&
    (a.courseName ?? '') === (b.courseName ?? '') &&
    (a.itemType ?? '') === (b.itemType ?? '') &&
    (a.title ?? '') === (b.title ?? '') &&
    (a.link ?? '') === (b.link ?? '') &&
    (a.dueDate ?? '') === (b.dueDate ?? '') &&
    (a.dueTime ?? '') === (b.dueTime ?? '') &&
    (a.publishedAt ?? '') === (b.publishedAt ?? '')
  );
}

async function backfillClassroomTodoDetails(
  env: WorkerEnv,
  itemsByKey: ReadonlyMap<string, {
    itemKey: string;
    courseName: string;
    itemType: 'coursework' | 'announcement';
    title: string;
    description: string;
    dueDate: string | null;
    dueTime: string | null;
    alternateLink: string;
    publishedAt: string;
  }>
): Promise<boolean> {
  if (itemsByKey.size === 0) return false;
  const allItems = Array.from(itemsByKey.values());

  const cas = await mutateTodosWithCas(env, (currentTodos) => {
    const nextTodos: TodoStore = { ...currentTodos };
    let changed = false;

    for (const [slotKey, list] of Object.entries(currentTodos)) {
      if (!Array.isArray(list)) continue;
      let slotChanged = false;
      const nextList = list.map((todo) => {
        const isClassroomTodo =
          todo.author?.userId === 'google_classroom' || todo.source?.type === 'google_classroom';
        if (!isClassroomTodo) return todo;

        let matched = todo.source?.itemKey ? itemsByKey.get(todo.source.itemKey) : undefined;
        if (!matched) {
          const cleanTodo = todo.text.replace(/^\[[^\]]+\]\s*/, '').replace(/\s+/g, '');
          if (cleanTodo.length >= 4) {
            matched = allItems.find((it) => {
              const titleClean = it.title.replace(/\s+/g, '');
              const descClean = it.description.replace(/\s+/g, '');
              return (
                (titleClean.length >= 4 &&
                  (cleanTodo.includes(titleClean) || titleClean.includes(cleanTodo))) ||
                (descClean.length >= 4 && descClean.includes(cleanTodo))
              );
            });
          }
        }
        if (!matched) return todo;

        const nextDetail = buildTodoDetailFromItem(matched);
        const nextSource = buildTodoSourceFromItem(matched);
        if (todo.detail !== nextDetail || !todoSourceEquals(todo.source, nextSource)) {
          slotChanged = true;
          changed = true;
          return {
            ...todo,
            ...(nextDetail ? { detail: nextDetail } : {}),
            source: nextSource,
          };
        }
        return todo;
      });
      if (slotChanged) {
        nextTodos[slotKey] = nextList;
      }
    }

    return { nextTodos, changed, result: changed };
  });

  if (cas.saved) {
    await invalidateTodosCache();
  }
  return cas.saved;
}

async function classroomGet<T>(accessToken: string, path: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLASSROOM_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${CLASSROOM_API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Classroom API ${resp.status}: ${errText.slice(0, 160)}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface GoogleClassroomSyncSummary {
  readonly coursesSynced: number;
  readonly itemsFetched: number;
  readonly tasksAdded: number;
  readonly skipped?: boolean;
  readonly error?: string;
}

export async function syncGoogleClassroom(
  env: WorkerEnv,
  options: { addTodos?: boolean } = {}
): Promise<GoogleClassroomSyncSummary> {
  const auth = await getGoogleClassroomAuth(env);
  if (!auth) {
    return { coursesSynced: 0, itemsFetched: 0, tasksAdded: 0, skipped: true };
  }

  const nowMs = Date.now();
  const lockAcquired = await acquireSettingLease(
    env,
    SYNC_LOCK_SETTING_KEY,
    nowMs,
    SYNC_LOCK_TTL_MS
  ).catch(() => true);
  if (!lockAcquired) {
    return { coursesSynced: 0, itemsFetched: 0, tasksAdded: 0, skipped: true };
  }

  try {
    const accessToken = await getValidGoogleAccessToken(env);
    const taipeiNow = getTaipeiNowParts(new Date(nowMs));

    const coursesRes = await classroomGet<{ courses?: RawClassroomCourse[] }>(
      accessToken,
      '/courses?courseStates=ACTIVE&pageSize=30'
    );
    const rawCourses = (coursesRes.courses ?? []).filter((c) => Boolean(c.id && c.name));
    await upsertGoogleClassroomCourses(
      env,
      rawCourses.map((c) => ({
        courseId: c.id!,
        name: cleanSnippet(c.name!, 80),
        section: cleanSnippet(c.section ?? '', 60),
        descriptionHeading: cleanSnippet(c.descriptionHeading ?? '', 120),
        alternateLink: c.alternateLink ?? '',
      }))
    );

    const allEnabledCourses = (await listGoogleClassroomCourses(env)).filter((c) => c.enabled);

    // Round-robin bounded course window keeps total subrequests safely under Workers' 50 limit.
    let selectedCourses = allEnabledCourses;
    if (allEnabledCourses.length > MAX_COURSES_PER_SYNC) {
      const rawCursor = Number((await getSetting(env, COURSE_CURSOR_SETTING_KEY)) ?? '0');
      const start =
        Number.isInteger(rawCursor) && rawCursor >= 0
          ? rawCursor % allEnabledCourses.length
          : 0;
      selectedCourses = [];
      for (let i = 0; i < MAX_COURSES_PER_SYNC; i += 1) {
        selectedCourses.push(allEnabledCourses[(start + i) % allEnabledCourses.length]!);
      }
      const nextCursor = (start + selectedCourses.length) % allEnabledCourses.length;
      await setSetting(env, COURSE_CURSOR_SETTING_KEY, String(nextCursor)).catch(() => undefined);
    }

    const fetchedItems: Array<{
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
    }> = [];

    const courseErrors: string[] = [];
    let courseFetchAttempts = 0;

    for (let i = 0; i < selectedCourses.length; i += COURSE_FETCH_CONCURRENCY) {
      const batch = selectedCourses.slice(i, i + COURSE_FETCH_CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (course) => {
          const encodedId = encodeURIComponent(course.courseId);
          courseFetchAttempts += 2;
          const [cwOutcome, annOutcome] = await Promise.all([
            classroomGet<{ courseWork?: RawClassroomCourseWork[] }>(
              accessToken,
              `/courses/${encodedId}/courseWork?pageSize=12&orderBy=updateTime%20desc`
            )
              .then((data) => ({ ok: true as const, data }))
              .catch((err) => ({
                ok: false as const,
                error: err instanceof Error ? err.message : String(err),
              })),
            classroomGet<{ announcements?: RawClassroomAnnouncement[] }>(
              accessToken,
              `/courses/${encodedId}/announcements?pageSize=8&orderBy=updateTime%20desc`
            )
              .then((data) => ({ ok: true as const, data }))
              .catch((err) => ({
                ok: false as const,
                error: err instanceof Error ? err.message : String(err),
              })),
          ]);
          return { course, cwOutcome, annOutcome };
        })
      );

      for (const { course, cwOutcome, annOutcome } of batchResults) {
        if (!cwOutcome.ok) courseErrors.push(cwOutcome.error);
        if (!annOutcome.ok) courseErrors.push(annOutcome.error);

        for (const cw of cwOutcome.ok ? (cwOutcome.data.courseWork ?? []) : []) {
          if (!cw.id || !cw.title) continue;
          const due = formatDueInTaipei(cw.dueDate, cw.dueTime);
          fetchedItems.push({
            itemKey: `cw:${course.courseId}:${cw.id}`,
            courseId: course.courseId,
            courseName: course.name,
            itemType: 'coursework',
            title: cleanSnippet(cw.title, 120),
            description: cleanMultilineText(cw.description ?? '', MAX_STORED_DESCRIPTION_CHARS),
            dueDate: due.dueDate,
            dueTime: due.dueTime,
            alternateLink: cw.alternateLink ?? course.alternateLink,
            publishedAt: cw.creationTime ?? '',
            updatedAt: cw.updateTime ?? cw.creationTime ?? '',
            fetchedAt: nowMs,
          });
        }

        for (const ann of annOutcome.ok ? (annOutcome.data.announcements ?? []) : []) {
          if (!ann.id || !ann.text) continue;
          const fullText = cleanMultilineText(ann.text, MAX_STORED_DESCRIPTION_CHARS);
          if (!fullText) continue;
          fetchedItems.push({
            itemKey: `ann:${course.courseId}:${ann.id}`,
            courseId: course.courseId,
            courseName: course.name,
            itemType: 'announcement',
            title: deriveAnnouncementTitle(fullText),
            description: fullText,
            dueDate: null,
            dueTime: null,
            alternateLink: ann.alternateLink ?? course.alternateLink,
            publishedAt: ann.creationTime ?? '',
            updatedAt: ann.updateTime ?? ann.creationTime ?? '',
            fetchedAt: nowMs,
          });
        }
      }
    }

    // Do not mask a complete API outage (e.g. 401/403/429/500 across every course) as a clean sync.
    if (courseFetchAttempts > 0 && courseErrors.length === courseFetchAttempts) {
      throw new Error(`Google Classroom 課程資料讀取失敗：${courseErrors[0] ?? 'unknown'}`);
    }

    // Cache retention: only upcoming/recent items survive the sync. Stale API
    // items are still upserted first so cached rows reflect Classroom (e.g. a
    // due date moved into the past), then pruneStaleGoogleClassroomItems removes
    // them unless they were already added to the timetable.
    const freshItems = fetchedItems.filter(
      (it) => !isStaleClassroomItem(it, taipeiNow.dateKey)
    );

    await upsertGoogleClassroomItems(env, fetchedItems);

    // Backfill from every API-fetched item (including stale ones) so timetable
    // todos created for old items still pick up edits made by the teacher.
    const fetchedByKey = new Map(fetchedItems.map((it) => [it.itemKey, it]));
    await backfillClassroomTodoDetails(env, fetchedByKey).catch(() => undefined);

    // Remove stale cached rows that were never turned into timetable todos;
    // items already added to the timetable (synced_task_count > 0) are kept.
    // Runs before AI sync so stale rows can never be sent to Gemini.
    await pruneStaleGoogleClassroomItems(env, taipeiNow.dateKey);

    let tasksAdded = 0;
    if (options.addTodos !== false && readEnvString(env, 'GEMINI_API_KEY')) {
      // Defense in depth: even if pruning fails, stale rows must not reach Gemini.
      const unsynced = (
        await listUnsyncedGoogleClassroomItems(
          env,
          taipeiNow.dateKey,
          MAX_AI_TASKS_PER_SYNC
        )
      ).filter((it) => !isStaleClassroomItem(it, taipeiNow.dateKey));
      if (unsynced.length > 0) {
        const allTodos = await getAllTodos(env);
        const syncedMarks: Array<{
          itemKey: string;
          taskCount: number;
          syncedTasks: GoogleClassroomSyncedTaskRecord[];
        }> = [];
        const tasksToCommit: TaskToAppend[] = [];
        const existingSignatures = new Set<string>();
        const existingItemKeys = new Set<string>();
        const syncIso = new Date(nowMs).toISOString();

        for (const [slotKey, list] of Object.entries(allTodos)) {
          if (!Array.isArray(list)) continue;
          for (const it of list) {
            existingSignatures.add(`${slotKey}:${it.text.replace(/\s+/g, '')}`);
            if (it.source?.itemKey) {
              existingItemKeys.add(it.source.itemKey);
            }
          }
        }

        for (const item of unsynced) {
          // Deduplicate by stable Classroom itemKey first so items already present in the
          // timetable are never duplicated if a prior markGoogleClassroomItemsSynced failed.
          if (existingItemKeys.has(item.itemKey)) {
            syncedMarks.push({
              itemKey: item.itemKey,
              taskCount: 1,
              syncedTasks: [],
            });
            continue;
          }

          const kindLabel = item.itemType === 'coursework' ? '作業' : '公告';
          const dueLabel = item.dueDate
            ? `（截止 ${item.dueDate}${item.dueTime ? ` ${item.dueTime}` : ''}）`
            : '';
          const promptInput = cleanSnippet(
            `Google Classroom ${kindLabel}【${item.courseName}】${item.title}${dueLabel}：${item.description}`,
            460
          );

          try {
            const parsed = await parseTasksWithGemini(env, promptInput, [], { allTodos });
            const itemRecords: GoogleClassroomSyncedTaskRecord[] = [];
            const detailText = buildTodoDetailFromItem(item);
            const sourceMeta = buildTodoSourceFromItem(item);

            if (parsed.action === 'add' && parsed.tasks.length > 0) {
              for (const t of parsed.tasks) {
                // Only add upcoming tasks (not already in the past)
                if (t.date < taipeiNow.dateKey) continue;
                const wk = t.week ?? clampWeek(weekOf(t.date));
                const key = `w${wk}_${t.period}-${t.day_of_week}`;
                const cleanText = t.content.replace(/\s+/g, '');
                const alreadyExists =
                  cleanText.length >= 4 &&
                  Array.from(existingSignatures).some(
                    (sig) => sig.startsWith(`${key}:`) && sig.includes(cleanText)
                  );
                if (alreadyExists) continue;
                existingSignatures.add(`${key}:${cleanText}`);

                const cat: TodoCategory =
                  t.category === 'exam' || t.category === 'homework' || t.category === 'bring'
                    ? t.category
                    : 'other';
                const cleanContent = t.content.trim();
                const cleanSubject = t.subject.trim();
                const textToStore =
                  cleanSubject && cleanSubject !== '其他事項' && !cleanContent.includes(cleanSubject)
                    ? `${cleanSubject}：${cleanContent}`
                    : cleanContent;
                const storedText = formatStoredTaskText(textToStore, cat);

                tasksToCommit.push({
                  ...t,
                  detail: detailText || t.detail || '',
                  source: sourceMeta,
                });
                itemRecords.push({
                  slotKey: key,
                  date: t.date,
                  week: wk,
                  dayOfWeek: t.day_of_week,
                  dayName: t.day_name || DAY_NAMES[t.day_of_week] || `週${t.day_of_week}`,
                  period: t.period,
                  periodName: t.period_name || PERIOD_NAME[t.period] || `第${t.period}節`,
                  subject: cleanSubject,
                  category: cat,
                  text: storedText,
                  addedAt: syncIso,
                });
              }
            }
            existingItemKeys.add(item.itemKey);
            syncedMarks.push({
              itemKey: item.itemKey,
              taskCount: itemRecords.length,
              syncedTasks: itemRecords,
            });
          } catch (err) {
            console.error('[google-classroom] AI parse failed for item', item.itemKey, err);
          }
        }

        if (tasksToCommit.length > 0) {
          const fallbackDateKey = taipeiNow.dateKey;
          const baseCreatedMs = Date.now();
          const prepared: Array<{ readonly slotKey: string; readonly item: TodoItem }> = [];
          for (let i = 0; i < tasksToCommit.length; i += 1) {
            const t = tasksToCommit[i]!;
            const safeDate = isValidDateKey(t.date) ? t.date : fallbackDateKey;
            const weekNum = t.week ?? clampWeek(weekOf(safeDate));
            const standardKey = `w${weekNum}_${t.period}-${t.day_of_week}`;
            const cat: TodoCategory =
              t.category === 'exam' || t.category === 'homework' || t.category === 'bring'
                ? t.category
                : 'other';
            const cleanContent = t.content.trim();
            const cleanSubject = t.subject.trim();
            const textToStore =
              cleanSubject && cleanSubject !== '其他事項' && !cleanContent.includes(cleanSubject)
                ? `${cleanSubject}：${cleanContent}`
                : cleanContent;
            const detail = typeof t.detail === 'string' ? t.detail.trim().slice(0, 4000) : '';
            prepared.push({
              slotKey: standardKey,
              item: {
                text: formatStoredTaskText(textToStore, cat),
                category: cat,
                done: false,
                ...(detail ? { detail } : {}),
                ...(t.source ? { source: t.source } : {}),
                author: {
                  userId: 'google_classroom',
                  name: 'Google Classroom',
                  displayName: 'Google Classroom',
                  pictureUrl: '',
                  seatNumber: null,
                },
                createdAt: new Date(baseCreatedMs + i).toISOString(),
              },
            });
          }
          // Commit Classroom todos without recording synthetic 'google_classroom' in
          // users or contributions leaderboards (F23).
          const cas = await mutateTodosWithCas(env, (currentTodos) => {
            const nextTodos: TodoStore = { ...currentTodos };
            for (const { slotKey, item } of prepared) {
              const existingList = Object.hasOwn(nextTodos, slotKey) ? (nextTodos[slotKey] ?? []) : [];
              nextTodos[slotKey] = [...existingList, item];
            }
            return { nextTodos, changed: true, result: prepared.length };
          });
          tasksAdded = cas.result;
          await invalidateTodosCache();
        }
        await markGoogleClassroomItemsSynced(env, syncedMarks);
      }
    }

    const partialWarn =
      courseErrors.length > 0 ? `部分課程讀取失敗 (${courseErrors.length}/${courseFetchAttempts})` : '';
    await recordGoogleClassroomSyncStatus(env, { lastSyncedAt: nowMs, lastError: partialWarn });
    return {
      coursesSynced: selectedCourses.length,
      // Fresh (recent/upcoming) API items actually written to the cache; stale ones are excluded.
      itemsFetched: freshItems.length,
      tasksAdded,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordGoogleClassroomSyncStatus(env, { lastError: msg }).catch(() => undefined);
    return {
      coursesSynced: 0,
      itemsFetched: 0,
      tasksAdded: 0,
      error: msg,
    };
  } finally {
    await releaseSettingLease(env, SYNC_LOCK_SETTING_KEY);
  }
}

export interface GoogleClassroomAddedRecord {
  readonly id: string;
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
  readonly status: 'active' | 'done' | 'removed';
  readonly itemKey: string;
  readonly courseName: string;
  readonly itemType: 'coursework' | 'announcement';
  readonly sourceTitle: string;
  readonly detail: string;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly alternateLink: string;
}

export async function getGoogleClassroomAddedRecords(
  env: WorkerEnv,
  recentItems: readonly GoogleClassroomItem[] = []
): Promise<GoogleClassroomAddedRecord[]> {
  const [allTodos, syncedItems] = await Promise.all([
    getAllTodos(env),
    listSyncedGoogleClassroomItems(env, 60),
  ]);

  const itemByKey = new Map<string, GoogleClassroomItem>();
  for (const it of recentItems) itemByKey.set(it.itemKey, it);
  for (const it of syncedItems) itemByKey.set(it.itemKey, it);

  const liveBySlotText = new Map<string, { done: boolean; createdAt: string }>();
  for (const [slotKey, list] of Object.entries(allTodos as TodoStore)) {
    if (!Array.isArray(list)) continue;
    for (const todo of list) {
      liveBySlotText.set(`${slotKey}|${todo.text}`, {
        done: Boolean(todo.done),
        createdAt: todo.createdAt ?? '',
      });
    }
  }

  const records: GoogleClassroomAddedRecord[] = [];
  const seenKeys = new Set<string>();

  for (const item of syncedItems) {
    for (let idx = 0; idx < item.syncedTasks.length; idx += 1) {
      const task = item.syncedTasks[idx]!;
      const sig = `${task.slotKey}|${task.text}`;
      seenKeys.add(sig);
      const live = liveBySlotText.get(sig);
      const status: 'active' | 'done' | 'removed' = live
        ? live.done
          ? 'done'
          : 'active'
        : 'removed';
      records.push({
        id: `${item.itemKey}:${idx}`,
        slotKey: task.slotKey,
        date: task.date,
        week: task.week,
        dayOfWeek: task.dayOfWeek,
        dayName: task.dayName,
        period: task.period,
        periodName: task.periodName,
        subject: task.subject,
        category: task.category,
        text: task.text,
        addedAt: task.addedAt || live?.createdAt || item.updatedAt,
        status,
        itemKey: item.itemKey,
        courseName: item.courseName,
        itemType: item.itemType,
        sourceTitle: item.title,
        detail: item.description || item.title,
        dueDate: item.dueDate,
        dueTime: item.dueTime,
        alternateLink: item.alternateLink,
      });
    }
  }

  // Also include any live Google Classroom todos added before migration 0011 (no synced_tasks_json yet)
  for (const [slotKey, list] of Object.entries(allTodos as TodoStore)) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i += 1) {
      const todo = list[i]!;
      const isClassroom =
        todo.author?.userId === 'google_classroom' || todo.source?.type === 'google_classroom';
      if (!isClassroom) continue;
      const sig = `${slotKey}|${todo.text}`;
      if (seenKeys.has(sig)) continue;
      seenKeys.add(sig);

      const meta = parseSlotKeyMeta(slotKey);
      const linkedItem = todo.source?.itemKey ? itemByKey.get(todo.source.itemKey) : undefined;
      records.push({
        id: `todo:${slotKey}:${i}:${todo.createdAt ?? ''}`,
        slotKey,
        date: '',
        week: meta.week,
        dayOfWeek: meta.dayOfWeek,
        dayName: meta.dayName,
        period: meta.period,
        periodName: meta.periodName,
        subject: meta.subject,
        category: todo.category ?? 'other',
        text: todo.text,
        addedAt: todo.createdAt ?? '',
        status: todo.done ? 'done' : 'active',
        itemKey: linkedItem?.itemKey ?? todo.source?.itemKey ?? '',
        courseName: linkedItem?.courseName ?? todo.source?.courseName ?? 'Google Classroom',
        itemType: linkedItem?.itemType ?? todo.source?.itemType ?? 'coursework',
        sourceTitle: linkedItem?.title ?? todo.source?.title ?? todo.text,
        detail: linkedItem?.description || todo.detail || linkedItem?.title || todo.text,
        dueDate: linkedItem?.dueDate ?? todo.source?.dueDate ?? null,
        dueTime: linkedItem?.dueTime ?? todo.source?.dueTime ?? null,
        alternateLink: linkedItem?.alternateLink ?? todo.source?.link ?? '',
      });
    }
  }

  records.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
  return records.slice(0, 60);
}

export async function buildClassroomContextForAi(env: WorkerEnv): Promise<string> {
  const auth = await getGoogleClassroomAuth(env);
  if (!auth || !auth.encrypted_refresh_token) return '';

  const todayKey = getTaipeiNowParts().dateKey;
  const items = (await listRecentGoogleClassroomItems(env, 20)).filter(
    (item) => !isStaleClassroomItem(item, todayKey)
  );
  if (items.length === 0) return '';

  const lines: string[] = [];
  let totalChars = 0;
  for (const item of items) {
    const kind = item.itemType === 'coursework' ? '作業' : '公告';
    const dueStr = item.dueDate
      ? `｜截止 ${item.dueDate}${item.dueTime ? ` ${item.dueTime}` : ''}`
      : '';
    const desc =
      item.description && item.description !== item.title
        ? ` — ${cleanSnippet(item.description, 120)}`
        : '';
    const line = `- [${item.courseName}｜${kind}${dueStr}] ${item.title}${desc}`;
    if (totalChars + line.length > 1800) break;
    lines.push(line);
    totalChars += line.length + 1;
  }
  return lines.join('\n');
}
