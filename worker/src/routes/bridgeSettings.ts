// Internal bridge-settings API for the external Node bridge.
// Authenticated with the shared SECONDARY_BOT_TOKEN bearer secret only (never an
// admin session) so the bridge can persist LINE credentials/state to D1 on hosts
// without a persistent disk (e.g. Render free tier).
//
// Two distinct key classes:
// - bridge_settings (new table): readable and writable by the bridge.
// - settings mirror keys: read-only here; the admin UI owns writes.
// Secrets such as secondary_bot_token live ONLY in bridge_settings and must never
// be written to the settings table (see ENV_ONLY_SETTING_KEYS in env.ts).

import { Hono, type Context } from 'hono';
import { getSettings } from '../db/repositories.ts';
import { readEnvString, type WorkerEnv } from '../env.ts';
import { createRateLimiter, timingSafeEqualStrings, type AppEnv } from '../security.ts';

/** Keys persisted in the dedicated bridge_settings table (read/write). */
export const BRIDGE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'secondary_bot_token',
  'secondary_bot_storage',
  'secondary_bot_ratelimit_state',
  'secondary_bot_risk_patterns',
  'secondary_bot_qr_restricted_until',
  'secondary_bot_instance_lease',
]);

/** Keys mirrored read-only from the existing settings table (GET only). */
export const BRIDGE_MIRROR_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'secondary_bot_enabled',
  'line_group_id',
]);

/** Bridge keys containing LINE credentials/session state encrypted at rest in D1. */
const ENCRYPTED_BRIDGE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'secondary_bot_token',
  'secondary_bot_storage',
]);

const ENC_PREFIX = 'enc:v1:';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Maximum stored value length (characters) accepted from the bridge. */
export const BRIDGE_SETTING_VALUE_MAX_LENGTH = 65536;

/** Cross-instance lease key; writes use an atomic conditional upsert. */
const INSTANCE_LEASE_KEY = 'secondary_bot_instance_lease';
const LEASE_OWNER_MAX_LENGTH = 200;
// A lease is only a deploy-overlap guard; reject absurd expiries from a buggy
// client so one instance cannot lock the bridge indefinitely.
const LEASE_MAX_FUTURE_MS = 10 * 60_000;
// Reject leases that are already (or almost) expired so a bridge whose clock is
// far behind the Worker cannot store a lease it believes is valid for 60s while
// another instance may already take over. Client TTL is 60s, so 15s is safe.
const LEASE_MIN_FUTURE_MS = 15_000;
// Atomic acquire/renew/release guard: apply only when the stored lease is
// free/malformed, belongs to the same owner, or has already expired.
// A lease row is replaceable when it is empty/malformed, has no usable owner or
// expiry (non-text owner, missing/non-numeric expiry), belongs to the same
// owner (trimmed), or is already expired. Keep this in sync with the D1 mock.
export const LEASE_CONDITIONAL_UPDATE =
  "UPDATE bridge_settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ? AND (value = '' OR CASE WHEN json_valid(value) = 1 THEN (COALESCE(json_type(value, '$.owner'), 'null') <> 'text' OR COALESCE(trim(json_extract(value, '$.owner')), '') = '' OR COALESCE(json_type(value, '$.expiresAt'), 'null') NOT IN ('integer', 'real') OR CAST(json_extract(value, '$.expiresAt') AS INTEGER) <= ? OR trim(json_extract(value, '$.owner')) = ?) ELSE 1 END)";

function bytesToBase64Url(bytes: Uint8Array): string {
  const SLICE = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += SLICE) {
    const sub = bytes.subarray(i, Math.min(i + SLICE, bytes.length));
    parts.push(String.fromCharCode.apply(null, sub as unknown as number[]));
  }
  return btoa(parts.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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

async function deriveBridgeAesKey(env: WorkerEnv): Promise<CryptoKey | null> {
  const secret = readEnvString(env, 'SESSION_SECRET');
  if (!secret) return null;
  const material = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`bridge-settings-aes:v1:${secret}`)
  );
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

async function encryptBridgeSettingValue(env: WorkerEnv, plaintext: string): Promise<string> {
  if (!plaintext) return '';
  const key = await deriveBridgeAesKey(env);
  if (!key) return plaintext;
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textEncoder.encode(plaintext))
  );
  return `${ENC_PREFIX}${bytesToBase64Url(iv)}.${bytesToBase64Url(cipher)}`;
}

async function decryptBridgeSettingValue(env: WorkerEnv, stored: string): Promise<string | null> {
  if (!stored || !stored.startsWith(ENC_PREFIX)) {
    // Legacy plaintext value or empty string: return as-is for backwards compatibility.
    return stored;
  }
  const key = await deriveBridgeAesKey(env);
  if (!key) return null;
  const body = stored.slice(ENC_PREFIX.length);
  const dot = body.indexOf('.');
  if (dot <= 0 || dot >= body.length - 1) return null;
  try {
    const iv = base64UrlToBytes(body.slice(0, dot));
    const cipher = base64UrlToBytes(body.slice(dot + 1));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipher as BufferSource
    );
    return textDecoder.decode(plain);
  } catch (err) {
    console.error('[bridge-settings] decrypt failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

function extractBearerToken(c: Context<AppEnv>): string | null {
  const authHeader = c.req.header('authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

function isAuthorized(c: Context<AppEnv>): boolean {
  const expected = readEnvString(c.env, 'SECONDARY_BOT_TOKEN');
  if (!expected) return false;
  const provided = extractBearerToken(c);
  if (!provided) return false;
  return timingSafeEqualStrings(provided, expected);
}

function noStore(c: Context<AppEnv>): void {
  c.header('Cache-Control', 'no-store');
}

function unauthorized(c: Context<AppEnv>): Response {
  noStore(c);
  return c.json(
    {
      success: false,
      error: '未授權的橋接設定存取',
      code: 'UNAUTHORIZED',
    },
    401
  );
}

function validationError(c: Context<AppEnv>, error: string): Response {
  noStore(c);
  return c.json(
    {
      success: false,
      error,
      code: 'VALIDATION_ERROR',
    },
    400
  );
}

function readOnlyKey(c: Context<AppEnv>): Response {
  noStore(c);
  return c.json(
    {
      success: false,
      error: '此設定鍵為唯讀鏡像，不可由橋接服務寫入',
      code: 'READ_ONLY_KEY',
    },
    400
  );
}

export function createBridgeSettingsRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // Dedicated limiter for the bridge API: runs before the bearer-token check so
  // unauthorized probes are throttled too. Independent from the general
  // /api/* limiter (bridge routes are mounted before it in index.ts), and its
  // in-memory state is per createApp()/isolate like every createRateLimiter().
  router.use('/api/internal/bridge-settings/*', async (c, next) => {
    // createRateLimiter's 429 does not set Cache-Control, so enforce no-store
    // on every bridge response (401/400/200/429) at the router layer.
    await next();
    noStore(c);
  });
  router.use(
    '/api/internal/bridge-settings/*',
    createRateLimiter({
      windowMs: 60_000,
      maxRequests: 300,
      message: '橋接設定請求過於頻繁，請稍後再試',
    })
  );

  router.get('/api/internal/bridge-settings/:key', async (c) => {
    if (!isAuthorized(c)) return unauthorized(c);

    const key = c.req.param('key');
    const isBridgeKey = BRIDGE_SETTINGS_KEYS.has(key);
    if (!isBridgeKey && !BRIDGE_MIRROR_SETTINGS_KEYS.has(key)) {
      return validationError(c, '不支援的橋接設定鍵');
    }

    let value: string | null = null;
    if (isBridgeKey) {
      const row = await c.env.DB.prepare('SELECT value FROM bridge_settings WHERE key = ?')
        .bind(key)
        .first<{ value: string }>();
      const rawValue = typeof row?.value === 'string' ? row.value : null;
      if (rawValue !== null && ENCRYPTED_BRIDGE_SETTINGS_KEYS.has(key)) {
        value = await decryptBridgeSettingValue(c.env, rawValue);
      } else {
        value = rawValue;
      }
    } else {
      // Respect ENV_SETTING_MAP overrides (e.g. LINE_GROUP_ID) consistently with the rest of the Worker.
      const settings = await getSettings(c.env);
      value = typeof settings[key] === 'string' ? settings[key]! : null;
    }

    noStore(c);
    return c.json({
      success: true,
      data: {
        key,
        value,
      },
    });
  });

  router.put('/api/internal/bridge-settings/:key', async (c) => {
    if (!isAuthorized(c)) return unauthorized(c);

    const key = c.req.param('key');
    if (BRIDGE_MIRROR_SETTINGS_KEYS.has(key)) return readOnlyKey(c);
    if (!BRIDGE_SETTINGS_KEYS.has(key)) {
      return validationError(c, '不支援的橋接設定鍵');
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return validationError(c, '請求內容必須為有效的 JSON 物件');
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return validationError(c, '請求內容必須為 JSON 物件');
    }
    const value = (raw as Record<string, unknown>).value;
    if (typeof value !== 'string') {
      return validationError(c, 'value 必須為字串');
    }
    if (value.length > BRIDGE_SETTING_VALUE_MAX_LENGTH) {
      return validationError(c, 'value 超過長度上限');
    }

    if (key === INSTANCE_LEASE_KEY) {
      const now = Date.now();
      const rawObject = raw as Record<string, unknown>;
      let leaseOwner = '';
      let leaseExpiresAt = 0;
      if (value === '') {
        // Release: the caller must prove which owner it thinks it is; the
        // conditional UPDATE below still refuses to clear another live lease.
        const ownerField = rawObject.owner;
        if (typeof ownerField !== 'string' || !ownerField.trim()) {
          return validationError(c, '釋放租約時必須提供 owner');
        }
        if (ownerField.length > LEASE_OWNER_MAX_LENGTH) {
          return validationError(c, 'owner 超過長度上限');
        }
        leaseOwner = ownerField.trim();
      } else {
        let parsedLease: unknown;
        try {
          parsedLease = JSON.parse(value);
        } catch {
          return validationError(c, '租約內容必須為有效的 JSON');
        }
        if (parsedLease === null || typeof parsedLease !== 'object' || Array.isArray(parsedLease)) {
          return validationError(c, '租約內容必須為 JSON 物件');
        }
        const lease = parsedLease as Record<string, unknown>;
        if (typeof lease.owner !== 'string' || !lease.owner.trim()) {
          return validationError(c, '租約缺少 owner');
        }
        if (lease.owner.length > LEASE_OWNER_MAX_LENGTH) {
          return validationError(c, '租約 owner 超過長度上限');
        }
        if (
          typeof lease.expiresAt !== 'number' ||
          !Number.isFinite(lease.expiresAt) ||
          !Number.isInteger(lease.expiresAt) ||
          lease.expiresAt <= 0
        ) {
          return validationError(c, '租約 expiresAt 必須為正整數毫秒');
        }
        if (lease.expiresAt > now + LEASE_MAX_FUTURE_MS) {
          return validationError(c, '租約到期時間過長');
        }
        if (lease.expiresAt <= now + LEASE_MIN_FUTURE_MS) {
          return validationError(c, '租約到期時間必須在未來');
        }
        leaseOwner = lease.owner.trim();
        leaseExpiresAt = lease.expiresAt;
      }

      // Store a canonical lease: a padded owner would be accepted by validation
      // (trimmed) but the SQL guard compares the stored JSON value, so keeping
      // " A " would stop the same client from renewing for the whole TTL.
      const leaseValue =
        value === ''
          ? ''
          : JSON.stringify({ owner: leaseOwner, expiresAt: leaseExpiresAt });

      // Two statements, each atomic: insert only when the row is absent, then
      // a guarded UPDATE. SQLite serializes writers, so only one instance can
      // satisfy the guard (same owner) or take over an expired lease at a time.
      const insert = await c.env.DB.prepare(
        'INSERT OR IGNORE INTO bridge_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)'
      )
        .bind(key, leaseValue)
        .run();
      let applied = Number(insert?.meta?.changes ?? 0) > 0;
      if (!applied) {
        const update = await c.env.DB.prepare(LEASE_CONDITIONAL_UPDATE)
          .bind(leaseValue, key, now, leaseOwner)
          .run();
        applied = Number(update?.meta?.changes ?? 0) > 0;
      }

      noStore(c);
      if (!applied) {
        return c.json(
          {
            success: false,
            error: '租約目前由其他橋接實例持有',
            code: 'LEASE_CONFLICT',
          },
          409
        );
      }
      return c.json({ success: true, data: { key } });
    }

    const storedValue = ENCRYPTED_BRIDGE_SETTINGS_KEYS.has(key)
      ? await encryptBridgeSettingValue(c.env, value)
      : value;

    await c.env.DB.prepare(
      'INSERT INTO bridge_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP'
    )
      .bind(key, storedValue)
      .run();

    noStore(c);
    return c.json({
      success: true,
      // Never echo the stored value (it can be a LINE secret or the full
      // session storage blob); the bridge only needs the key it wrote.
      data: { key },
    });
  });

  return router;
}
