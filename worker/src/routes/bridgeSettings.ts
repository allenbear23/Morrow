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
import { readEnvString } from '../env.ts';
import { createRateLimiter, timingSafeEqualStrings, type AppEnv } from '../security.ts';

/** Keys persisted in the dedicated bridge_settings table (read/write). */
export const BRIDGE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'secondary_bot_token',
  'secondary_bot_storage',
  'secondary_bot_ratelimit_state',
  'secondary_bot_risk_patterns',
  'secondary_bot_qr_restricted_until',
]);

/** Keys mirrored read-only from the existing settings table (GET only). */
export const BRIDGE_MIRROR_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'secondary_bot_enabled',
  'line_group_id',
]);

/** Maximum stored value length (characters) accepted from the bridge. */
export const BRIDGE_SETTING_VALUE_MAX_LENGTH = 65536;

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
      value = typeof row?.value === 'string' ? row.value : null;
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

    await c.env.DB.prepare(
      'INSERT INTO bridge_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP'
    )
      .bind(key, value)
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
