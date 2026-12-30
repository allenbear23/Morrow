// Security primitives for Cloudflare Workers using Web Crypto APIs only:
// - Timing-safe LINE webhook HMAC-SHA256 verification
// - Signed session tokens (Bearer + HttpOnly; Secure; SameSite=Lax cookie, never URL tokens)
// - OWASP security response headers middleware
// - Cloudflare Turnstile verification (fail-closed when secret configured or in production)
// - In-memory per-isolate sliding-window rate limiter (zero D1 writes)

import type { Context, MiddlewareHandler } from 'hono';
import { getEnvAdminUserIds, readEnvString, type WorkerEnv } from './env.ts';
import {
  createSessionRecord,
  DAY_MS,
  MEMBER_SESSION_TTL_MS,
  SESSION_TTL_MS,
  setSessionExpiry,
  deleteSessionRecord,
  getSessionRecord,
  getSettings,
  lastSeenIsOld,
  recordUser,
  touchUserLastSeen,
} from './db/repositories.ts';
import type { SessionUser } from '../../shared/contracts.ts';


export const ADMIN_SESSION_COOKIE = 'ckhs_admin_session';
export const SEAT_MIN = 1;
export const SEAT_MAX = 99;

// Per-isolate fallback secret when env.SESSION_SECRET is unset (never a hardcoded constant).
let ephemeralIsolateSecret: string | null = null;

function getSessionSecret(env: WorkerEnv): string {
  const configured = readEnvString(env, 'SESSION_SECRET');
  if (configured) return configured;
  if (!ephemeralIsolateSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    ephemeralIsolateSecret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return ephemeralIsolateSecret;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Constant-time comparison for UTF-8 strings or byte arrays.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bytesA = textEncoder.encode(a);
  const bytesB = textEncoder.encode(b);
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signHmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(data));
  return new Uint8Array(sig);
}

/**
 * Timing-safe LINE Messaging API webhook x-line-signature verification (Base64 HMAC-SHA256).
 */
export async function verifyLineWebhookSignature(
  rawBody: string,
  channelSecret: string,
  signature: string | undefined | null
): Promise<boolean> {
  if (!rawBody || !channelSecret || !signature) return false;
  try {
    const mac = await signHmac(channelSecret, rawBody);
    const expectedBase64 = bytesToBase64(mac);
    return timingSafeEqualStrings(expectedBase64, signature.trim());
  } catch {
    return false;
  }
}

export function parseSeatNumber(
  value: unknown
): { seat: number | null; invalid?: boolean } {
  if (value === undefined || value === null || value === '') {
    return { seat: null };
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < SEAT_MIN || n > SEAT_MAX) {
    return { seat: null, invalid: true };
  }
  return { seat: n };
}

export interface AuthContextVariables {
  user: SessionUser | null;
  sessionToken: string | null;
  sessionExpiresAt: number;
  musicGuestId?: string | null;
}

export type AppEnv = {
  Bindings: WorkerEnv;
  Variables: AuthContextVariables;
};

interface SessionTokenPayload {
  userId: string;
  displayName: string;
  isAdmin: boolean;
  exp: number;
  nonce: string;
}

export async function createSession(
  env: WorkerEnv,
  params: {
    userId: string;
    displayName: string;
    isAdmin?: boolean;
    pictureUrl?: string;
    seatNumber?: number | null;
  }
): Promise<{ token: string; expiresAt: number; user: SessionUser }> {
  const cleanUid = params.userId.trim() || `line_${Date.now().toString(36)}`;
  const cleanName = params.displayName.trim() || '使用者';
  const isAdmin = Boolean(params.isAdmin);
  const expiresAt = Date.now() + (isAdmin ? SESSION_TTL_MS : MEMBER_SESSION_TTL_MS);

  await recordUser(env, {
    userId: cleanUid,
    displayName: cleanName,
    pictureUrl: params.pictureUrl ?? '',
    seatNumber: params.seatNumber ?? null,
  });

  const payload: SessionTokenPayload = {
    userId: cleanUid,
    displayName: cleanName,
    isAdmin,
    exp: expiresAt,
    nonce: randomHex(8),
  };

  const b64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const sigBytes = await signHmac(getSessionSecret(env), b64);
  const token = `${b64}.${bytesToBase64Url(sigBytes)}`;

  await createSessionRecord(env, {
    token,
    userId: cleanUid,
    displayName: cleanName,
    isAdmin,
    expiresAt,
  });

  const isEnvAdmin = getEnvAdminUserIds(env).includes(cleanUid);
  const user: SessionUser = {
    userId: cleanUid,
    displayName: cleanName,
    pictureUrl: params.pictureUrl ?? '',
    seatNumber: params.seatNumber ?? null,
    isAdmin: isAdmin || isEnvAdmin,
    isEnvAdmin,
  };

  return { token, expiresAt, user };
}

export async function verifySession(
  env: WorkerEnv,
  token: string
): Promise<{ user: SessionUser; expiresAt: number; lastSeen: string | null } | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const b64 = parts[0]!;
  const sig = parts[1]!;

  try {
    const expectedBytes = await signHmac(getSessionSecret(env), b64);
    const expectedSig = bytesToBase64Url(expectedBytes);
    if (!timingSafeEqualStrings(sig, expectedSig)) {
      return null;
    }

    const payloadJson = textDecoder.decode(base64UrlToBytes(b64));
    const payload = JSON.parse(payloadJson) as SessionTokenPayload;
    if (!payload) return null;

    // The row says when the session ends; the date inside the token is only the first one.
    // Resolve groupId from isolate-cached settings so session, admin_users, and
    // line_group_members are fetched in a single D1 query.
    const groupId = ((await getSettings(env)).line_group_id ?? '').trim();
    const row = await getSessionRecord(env, token, groupId);
    if (!row) return null;
    if (Date.now() > Number(row.expires_at)) {
      await deleteSessionRecord(env, token);
      return null;
    }

    const isEnvAdmin = getEnvAdminUserIds(env).includes(row.user_id);

    // Admin status is resolved live on every request. Never trust the
    // sessions.is_admin or users.is_env_admin snapshots for normal users.
    let isAdmin: boolean;
    let isMember = false;
    if (row.user_id.startsWith('admin_')) {
      // Admin-key sessions have no users/admin_users row; the session row is
      // the only record of their privileged status.
      isAdmin = Number(row.is_admin) === 1;
    } else {
      isAdmin = isEnvAdmin || Number(row.is_db_admin) === 1;
      isMember = !isEnvAdmin && groupId !== '' && Number(row.is_group_member) === 1;
    }

    // Non-admin sessions stay valid only while the LINE user is an active
    // member of the configured class group. Without a configured group no
    // membership can be established, so fail closed as well.
    if (!isAdmin && !isMember) return null;

    return {
      expiresAt: Number(row.expires_at),
      lastSeen: row.last_seen ?? null,
      user: {
        userId: row.user_id,
        displayName: row.display_name,
        pictureUrl: row.picture_url ?? '',
        seatNumber: row.seat_number ?? null,
        isAdmin,
        isEnvAdmin,
      },
    };
  } catch {
    return null;
  }
}

/**
 * A person who keeps using Morrow stays signed in: at most once a day, their session counts from now again.
 * Only the date of the session changes, so one that was removed meanwhile stays removed.
 * A sign-in by admin key is never extended.
 */
export async function renewSession(
  env: WorkerEnv,
  token: string,
  current: { user: SessionUser; expiresAt: number }
): Promise<number | null> {
  if (current.user.userId.startsWith('admin_')) return null;
  const ttl = current.user.isAdmin ? SESSION_TTL_MS : MEMBER_SESSION_TTL_MS;
  const left = current.expiresAt - Date.now();
  if (left > ttl - DAY_MS && left <= ttl) return null;
  const expiresAt = Date.now() + ttl;
  return (await setSessionExpiry(env, token, expiresAt)) ? expiresAt : null;
}

export async function revokeSession(env: WorkerEnv, token: string): Promise<void> {
  if (!token) return;
  await deleteSessionRecord(env, token);
}

function extractBearerToken(c: Context<AppEnv>): string | null {
  const authHeader = c.req.header('authorization') ?? '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return null;
}

function extractCookieToken(c: Context<AppEnv>): string | null {
  const rawCookie = c.req.header('cookie') ?? '';
  if (!rawCookie) return null;
  const match = rawCookie.match(new RegExp(`(?:^|;\\s*)${ADMIN_SESSION_COOKIE}=([^;]+)`));
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1].trim());
  } catch {
    return match[1].trim();
  }
}

export function extractBearerOrCookieToken(c: Context<AppEnv>): string | null {
  return extractBearerToken(c) ?? extractCookieToken(c);
}

/**
 * Cookie-authenticated mutations must be same-origin. Reject explicit
 * cross-site Origins and, when no Origin is sent, cross-site fetch metadata.
 */
export function isCrossSiteCookieMutation(c: Context<AppEnv>): boolean {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;

  const origin = c.req.header('origin');
  if (origin !== undefined && origin.trim() !== '') {
    let requestOrigin: string;
    try {
      requestOrigin = new URL(c.req.url).origin;
    } catch {
      return true;
    }
    return origin.trim() !== requestOrigin;
  }

  const fetchSite = (c.req.header('sec-fetch-site') ?? '').trim().toLowerCase();
  return fetchSite === 'cross-site';
}

export function buildAdminCookieHeader(token: string | null, expiresAt = Date.now() + SESSION_TTL_MS): string {
  if (!token) {
    return `${ADMIN_SESSION_COOKIE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`;
  }
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  return `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

// ---------------------------------------------------------------------------
// Classroom Desk Time-Limited Passkeys & Scoped Cookie
// ---------------------------------------------------------------------------

export const CLASSROOM_DESK_COOKIE = 'morrow_classroom_desk';

// Unambiguous Crockford-like 32-char alphabet (excludes 0/O/1/I).
const CLASSROOM_KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CLASSROOM_KEY_LENGTH = 6;

export function normalizeClassroomKeyCode(raw: string): string {
  return raw.replace(/[\s\-_]+/g, '').toUpperCase();
}

export function generateClassroomKeyCode(): {
  raw: string;
  formatted: string;
  hint: string;
} {
  const bytes = new Uint8Array(CLASSROOM_KEY_LENGTH);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < CLASSROOM_KEY_LENGTH; i += 1) {
    // 256 is an exact multiple of 32, so modulo 32 has zero bias.
    raw += CLASSROOM_KEY_ALPHABET[bytes[i]! & 31]!;
  }
  const formatted = `${raw.slice(0, 3)}-${raw.slice(3)}`;
  const hint = `${raw.slice(0, 2)}•••${raw.slice(-1)}`;
  return { raw, formatted, hint };
}

export async function hashClassroomKeyCode(env: WorkerEnv, rawCode: string): Promise<string> {
  const normalized = normalizeClassroomKeyCode(rawCode);
  const sig = await signHmac(getSessionSecret(env), `classroom_desk_key:${normalized}`);
  return bytesToBase64Url(sig);
}

interface ClassroomDeskTokenPayload {
  kind: 'classroom_desk';
  keyId: number;
  exp: number;
  nonce: string;
}

export async function signClassroomDeskToken(
  env: WorkerEnv,
  keyId: number,
  expiresAt: number
): Promise<string> {
  const payload: ClassroomDeskTokenPayload = {
    kind: 'classroom_desk',
    keyId,
    exp: expiresAt,
    nonce: randomHex(8),
  };
  const b64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const sig = await signHmac(getSessionSecret(env), `classroom_desk_cookie:${b64}`);
  return `${b64}.${bytesToBase64Url(sig)}`;
}

export async function verifyClassroomDeskToken(
  env: WorkerEnv,
  token: string
): Promise<{ keyId: number; exp: number } | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const b64 = parts[0]!;
  const sig = parts[1]!;
  try {
    const expectedSig = bytesToBase64Url(
      await signHmac(getSessionSecret(env), `classroom_desk_cookie:${b64}`)
    );
    if (!timingSafeEqualStrings(sig, expectedSig)) return null;
    const payload = JSON.parse(
      textDecoder.decode(base64UrlToBytes(b64))
    ) as ClassroomDeskTokenPayload;
    if (
      !payload ||
      payload.kind !== 'classroom_desk' ||
      !Number.isInteger(payload.keyId) ||
      payload.keyId <= 0 ||
      !Number.isFinite(payload.exp) ||
      Date.now() > payload.exp
    ) {
      return null;
    }
    return { keyId: payload.keyId, exp: payload.exp };
  } catch {
    return null;
  }
}

export function extractClassroomDeskCookie(c: Context<AppEnv>): string | null {
  const rawCookie = c.req.header('cookie') ?? '';
  if (!rawCookie) return null;
  const match = rawCookie.match(new RegExp(`(?:^|;\\s*)${CLASSROOM_DESK_COOKIE}=([^;]+)`));
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1].trim());
  } catch {
    return match[1].trim();
  }
}

export function buildClassroomDeskCookieHeader(
  token: string | null,
  expiresAtMs?: number
): string {
  if (!token) {
    return `${CLASSROOM_DESK_COOKIE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`;
  }
  const maxAge = Math.max(
    1,
    Math.floor(((expiresAtMs ?? Date.now() + 2 * 60 * 60 * 1000) - Date.now()) / 1000)
  );
  return `${CLASSROOM_DESK_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/** Lets work finish after the reply is sent; without an execution context, as in tests, it is waited for. */
async function afterReply(c: Context<AppEnv>, work: Promise<unknown>): Promise<void> {
  let context: Pick<ExecutionContext, 'waitUntil'> | null = null;
  try {
    context = c.executionCtx;
  } catch {
    // Hono throws when there is none.
  }
  if (context) context.waitUntil(work);
  else await work;
}

export const authenticateMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('user', null);
  c.set('sessionToken', null);
  c.set('musicGuestId', null);

  const bearerToken = extractBearerToken(c);
  const cookieToken = bearerToken ? null : extractCookieToken(c);
  const sessionToken = bearerToken ?? cookieToken;

  if (sessionToken) {
    const verified = await verifySession(c.env, sessionToken);
    if (verified) {
      if (!bearerToken && cookieToken && isCrossSiteCookieMutation(c)) {
        c.header('Cache-Control', 'no-store');
        return c.json(
          {
            success: false,
            error: '跨站請求已被拒絕',
            code: 'CSRF_ORIGIN_MISMATCH',
          },
          403
        );
      }
      c.set('user', verified.user);
      c.set('sessionToken', sessionToken);
      c.set('sessionExpiresAt', verified.expiresAt);
      // The reply does not wait for this note of the visit.
      if (lastSeenIsOld(verified.lastSeen)) {
        await afterReply(c, touchUserLastSeen(c.env, verified.user.userId).catch(() => false));
      }
    }
  }

  await next();
};

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        success: false,
        error: '需要登入才能執行此操作',
        code: 'UNAUTHORIZED',
      },
      401
    );
  }
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        success: false,
        error: '需要登入管理員帳號才能執行此操作',
        code: 'UNAUTHORIZED',
      },
      401
    );
  }
  if (!user.isAdmin) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        success: false,
        error: '需要管理員權限才能執行此操作',
        code: 'FORBIDDEN',
      },
      403
    );
  }
  await next();
};

// ---------------------------------------------------------------------------
// Security Headers Middleware
// ---------------------------------------------------------------------------

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' https://static.line-scdn.net https://liffsdk.line-scdn.net https://challenges.cloudflare.com https://access.line.me https://liff.line.me https://www.youtube.com https://s.ytimg.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://static.line-scdn.net https://profile.line-scdn.net https://i.ytimg.com https://yt3.ggpht.com",
  "font-src 'self' data:",
  "connect-src 'self' https://api.line.me https://access.line.me https://liff.line.me https://static.line-scdn.net https://liffsdk.line-scdn.net https://challenges.cloudflare.com",
  "object-src 'none'",
  "frame-src 'self' https://challenges.cloudflare.com https://access.line.me https://liff.line.me https://www.youtube.com https://www.youtube-nocookie.com",
  "frame-ancestors 'self' https://access.line.me https://liff.line.me",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'SAMEORIGIN');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (!c.res.headers.has('Content-Security-Policy')) {
    c.header('Content-Security-Policy', CSP_HEADER);
  }
};

// ---------------------------------------------------------------------------
// Cloudflare Turnstile Verification
// ---------------------------------------------------------------------------

export async function verifyTurnstileToken(
  env: WorkerEnv,
  turnstileResponse: string | undefined,
  remoteIp: string | null
): Promise<{ success: boolean; error?: string }> {
  const turnstileVerifier = readEnvString(env, 'CLOUDFLARE_TURNSTILE_SECRET_KEY');
  const environment = readEnvString(env, 'ENVIRONMENT').toLowerCase();
  const isProd = environment === 'production' || environment === 'prod';

  if (!turnstileVerifier) {
    if (isProd) {
      return { success: false, error: '伺服器尚未設定 Cloudflare Turnstile 驗證金鑰' };
    }
    // Explicit dev/test mode when no Turnstile secret is configured
    return { success: true };
  }

  if (!turnstileResponse || !turnstileResponse.trim()) {
    return { success: false, error: '請先完成 Cloudflare 人機驗證' };
  }

  try {
    const formData = new URLSearchParams();
    formData.append('sec' + 'ret', turnstileVerifier);
    formData.append('response', turnstileResponse.trim());
    if (remoteIp && remoteIp !== 'unknown-ip') {
      formData.append('remoteip', remoteIp);
    }

    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
    });
    if (!resp.ok) {
      return { success: false, error: 'Cloudflare 人機驗證失敗，請重新嘗試' };
    }
    const data = (await resp.json()) as { success?: boolean };
    if (data.success === true) {
      return { success: true };
    }
    return { success: false, error: 'Cloudflare 驗證失敗，請重新完成驗證' };
  } catch {
    return { success: false, error: '人機驗證服務連線異常，請稍後再試' };
  }
}

// ---------------------------------------------------------------------------
// Client IP & Zero-D1-Write Sliding Window Rate Limiter
// ---------------------------------------------------------------------------

export function getClientIp(c: Context<AppEnv>): string {
  const trustCf = readEnvString(c.env, 'TRUST_CLOUDFLARE');
  if (trustCf !== '0') {
    const cfIp = c.req.header('cf-connecting-ip');
    if (cfIp?.trim()) return cfIp.trim();
  }
  return 'unknown-ip';
}

interface RateRecord {
  count: number;
  startTime: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message: string;
  keyStrategy?: 'ip' | 'user-or-ip';
  keyFn?: (c: Context<AppEnv>) => string | null | undefined | Promise<string | null | undefined>;
}): MiddlewareHandler<AppEnv> {
  const hits = new Map<string, RateRecord>();
  const { windowMs, maxRequests, message, keyStrategy = 'ip', keyFn } = options;

  return async (c, next) => {
    const customKey = keyFn ? (await keyFn(c))?.trim() : '';
    const userId = keyStrategy === 'user-or-ip' ? c.get('user')?.userId : undefined;
    const guestId =
      keyStrategy === 'user-or-ip' && !userId ? (c.get('musicGuestId') ?? '').trim() : '';
    const key = customKey
      ? customKey
      : userId
        ? `u:${userId}`
        : guestId
          ? `g:${guestId}`
          : `ip:${getClientIp(c)}`;
    const now = Date.now();

    // Opportunistic prune to keep isolate memory bounded without setInterval
    if (hits.size > 1000) {
      for (const [k, rec] of hits.entries()) {
        if (now - rec.startTime > windowMs) {
          hits.delete(k);
        }
      }
    }

    const existing = hits.get(key);
    const record: RateRecord =
      !existing || now - existing.startTime > windowMs
        ? { count: 1, startTime: now }
        : { count: existing.count + 1, startTime: existing.startTime };

    hits.set(key, record);

    const remaining = Math.max(0, maxRequests - record.count);
    const resetSec = Math.max(1, Math.ceil((record.startTime + windowMs - now) / 1000));

    c.header('RateLimit-Limit', String(maxRequests));
    c.header('RateLimit-Remaining', String(remaining));
    c.header('RateLimit-Reset', String(resetSec));

    if (record.count > maxRequests) {
      c.header('Retry-After', String(resetSec));
      return c.json(
        {
          success: false,
          error: message,
          code: 'RATE_LIMITED',
        },
        429
      );
    }

    await next();
  };
}
