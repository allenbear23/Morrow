// Google Classroom Data API (v1) OAuth 2.0 integration, encrypted token storage,
// scheduled coursework/announcement sync into Morrow todos, and AI Q&A context builder.

import { readEnvString, type WorkerEnv } from '../env.ts';
import { getAllTodos } from '../db/repositories.ts';
import {
  clearGoogleClassroomAuth,
  getGoogleClassroomAuth,
  listGoogleClassroomCourses,
  listRecentGoogleClassroomItems,
  listUnsyncedGoogleClassroomItems,
  markGoogleClassroomItemsSynced,
  recordGoogleClassroomSyncStatus,
  saveGoogleClassroomAuth,
  updateGoogleClassroomTokens,
  upsertGoogleClassroomCourses,
  upsertGoogleClassroomItems,
} from '../db/googleClassroom.ts';
import { timingSafeEqualStrings } from '../security.ts';
import { appendTasksToTodos, parseTasksWithGemini } from './aiParser.ts';
import { invalidateTodosCache } from './edgeCache.ts';
import { clampWeek, diffDays, getTaipeiNowParts, weekOf } from '../../../shared/dates.ts';
import type { AiParsedTask } from '../../../shared/contracts.ts';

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
const MAX_SYNC_COURSES = 12;
const MAX_AI_TASKS_PER_SYNC = 5;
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
  return (
    readEnvString(env, 'SESSION_SECRET') ||
    readEnvString(env, 'GOOGLE_OAUTH_CLIENT_SECRET') ||
    readEnvString(env, 'ADMIN_KEY') ||
    'morrow-google-classroom-dev-secret'
  );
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
  const payload = {
    uid: adminUserId,
    exp: Date.now() + OAUTH_STATE_TTL_MS,
    nonce: bytesToBase64Url(nonceBytes),
  };
  const payloadB64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const sig = await signState(env, payloadB64);
  return `${payloadB64}.${sig}`;
}

export async function verifyGoogleOAuthState(
  env: WorkerEnv,
  state: string
): Promise<{ userId: string } | null> {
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
    };
    if (!parsed.uid || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return { userId: parsed.uid };
  } catch {
    return null;
  }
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
  if (dueTime && (typeof dueTime.hours === 'number' || typeof dueTime.minutes === 'number')) {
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

async function classroomGet<T>(accessToken: string, path: string): Promise<T> {
  const resp = await fetch(`${CLASSROOM_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Classroom API ${resp.status}: ${errText.slice(0, 160)}`);
  }
  return (await resp.json()) as T;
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

  try {
    const accessToken = await getValidGoogleAccessToken(env);
    const nowMs = Date.now();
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

    const enabledCourses = (await listGoogleClassroomCourses(env))
      .filter((c) => c.enabled)
      .slice(0, MAX_SYNC_COURSES);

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

    for (const course of enabledCourses) {
      const encodedId = encodeURIComponent(course.courseId);
      const [cwRes, annRes] = await Promise.all([
        classroomGet<{ courseWork?: RawClassroomCourseWork[] }>(
          accessToken,
          `/courses/${encodedId}/courseWork?pageSize=12&orderBy=updateTime%20desc`
        ).catch(() => ({ courseWork: [] })),
        classroomGet<{ announcements?: RawClassroomAnnouncement[] }>(
          accessToken,
          `/courses/${encodedId}/announcements?pageSize=8&orderBy=updateTime%20desc`
        ).catch(() => ({ announcements: [] })),
      ]);

      for (const cw of cwRes.courseWork ?? []) {
        if (!cw.id || !cw.title) continue;
        const due = formatDueInTaipei(cw.dueDate, cw.dueTime);
        fetchedItems.push({
          itemKey: `cw:${course.courseId}:${cw.id}`,
          courseId: course.courseId,
          courseName: course.name,
          itemType: 'coursework',
          title: cleanSnippet(cw.title, 120),
          description: cleanSnippet(cw.description ?? '', 500),
          dueDate: due.dueDate,
          dueTime: due.dueTime,
          alternateLink: cw.alternateLink ?? course.alternateLink,
          publishedAt: cw.creationTime ?? '',
          updatedAt: cw.updateTime ?? cw.creationTime ?? '',
          fetchedAt: nowMs,
        });
      }

      for (const ann of annRes.announcements ?? []) {
        if (!ann.id || !ann.text) continue;
        const textClean = cleanSnippet(ann.text, 500);
        if (!textClean) continue;
        fetchedItems.push({
          itemKey: `ann:${course.courseId}:${ann.id}`,
          courseId: course.courseId,
          courseName: course.name,
          itemType: 'announcement',
          title: cleanSnippet(textClean.split(/[。！？\n]/)[0] ?? textClean, 80),
          description: textClean,
          dueDate: null,
          dueTime: null,
          alternateLink: ann.alternateLink ?? course.alternateLink,
          publishedAt: ann.creationTime ?? '',
          updatedAt: ann.updateTime ?? ann.creationTime ?? '',
          fetchedAt: nowMs,
        });
      }
    }

    await upsertGoogleClassroomItems(env, fetchedItems);

    let tasksAdded = 0;
    if (options.addTodos !== false && readEnvString(env, 'GEMINI_API_KEY')) {
      const unsynced = await listUnsyncedGoogleClassroomItems(
        env,
        taipeiNow.dateKey,
        MAX_AI_TASKS_PER_SYNC
      );
      if (unsynced.length > 0) {
        const allTodos = await getAllTodos(env);
        const syncedMarks: Array<{ itemKey: string; taskCount: number }> = [];
        const tasksToCommit: AiParsedTask[] = [];
        const existingSignatures = new Set<string>();

        for (const [slotKey, list] of Object.entries(allTodos)) {
          if (!Array.isArray(list)) continue;
          for (const it of list) {
            existingSignatures.add(`${slotKey}:${it.text.replace(/\s+/g, '')}`);
          }
        }

        for (const item of unsynced) {
          // Skip stale announcements older than 14 days so initial sync doesn't flood old posts.
          if (item.itemType === 'announcement' && item.updatedAt) {
            const updatedDateKey = item.updatedAt.slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(updatedDateKey) && diffDays(updatedDateKey, taipeiNow.dateKey) > 14) {
              syncedMarks.push({ itemKey: item.itemKey, taskCount: 0 });
              continue;
            }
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
            let addedForItem = 0;
            if (parsed.action === 'add' && parsed.tasks.length > 0) {
              for (const t of parsed.tasks) {
                // Only add upcoming tasks (not already in the past)
                if (t.date < taipeiNow.dateKey) continue;
                const wk = t.week ?? clampWeek(weekOf(t.date));
                const key = `w${wk}_${t.period}-${t.day_of_week}`;
                const cleanText = t.content.replace(/\s+/g, '');
                const alreadyExists = Array.from(existingSignatures).some(
                  (sig) => sig.startsWith(`${key}:`) && sig.includes(cleanText)
                );
                if (alreadyExists) continue;
                existingSignatures.add(`${key}:${cleanText}`);
                tasksToCommit.push(t);
                addedForItem += 1;
              }
            }
            syncedMarks.push({ itemKey: item.itemKey, taskCount: addedForItem });
          } catch (err) {
            console.error('[google-classroom] AI parse failed for item', item.itemKey, err);
          }
        }

        if (tasksToCommit.length > 0) {
          tasksAdded = await appendTasksToTodos(env, tasksToCommit, {
            userId: 'google_classroom',
            name: 'Google Classroom',
            displayName: 'Google Classroom',
            pictureUrl: '',
            seatNumber: null,
          });
          await invalidateTodosCache();
        }
        await markGoogleClassroomItemsSynced(env, syncedMarks);
      }
    }

    await recordGoogleClassroomSyncStatus(env, { lastSyncedAt: nowMs, lastError: '' });
    return {
      coursesSynced: enabledCourses.length,
      itemsFetched: fetchedItems.length,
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
  }
}

export async function buildClassroomContextForAi(env: WorkerEnv): Promise<string> {
  const items = await listRecentGoogleClassroomItems(env, 20);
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
        ? ` — ${cleanSnippet(item.description, 100)}`
        : '';
    const line = `- [${item.courseName}｜${kind}${dueStr}] ${item.title}${desc}`;
    if (totalChars + line.length > 1800) break;
    lines.push(line);
    totalChars += line.length + 1;
  }
  return lines.join('\n');
}
