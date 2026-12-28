// Typed Cloudflare Worker environment bindings and env-only secret enforcement.

export interface WorkerEnv {
  readonly DB: D1Database;
  readonly ASSETS?: Fetcher;
  readonly LINE_CHANNEL_ACCESS_TOKEN?: string;
  readonly LINE_CHANNEL_SECRET?: string;
  readonly LINE_CHANNEL_ID?: string;
  readonly LINE_ALLOWED_CHANNEL_IDS?: string;
  readonly LINE_LIFF_ID?: string;
  readonly LINE_GROUP_ID?: string;
  readonly GEMINI_API_KEY?: string;
  readonly YT_API_KEY?: string;
  readonly ADMIN_KEY?: string;
  readonly ADMIN_USER_IDS?: string;
  readonly SESSION_SECRET?: string;
  readonly CLOUDFLARE_TURNSTILE_SITE_KEY?: string;
  readonly CLOUDFLARE_TURNSTILE_SECRET_KEY?: string;
  readonly SITE_URL?: string;
  readonly WEATHER_ENABLED?: string;
  readonly WEATHER_LOCATION?: string;
  readonly SECONDARY_BOT_ENABLED?: string;
  readonly SECONDARY_BOT_URL?: string;
  readonly SECONDARY_BOT_TOKEN?: string;
  readonly TRUST_CLOUDFLARE?: string;
  readonly ENVIRONMENT?: string;
  readonly GOOGLE_OAUTH_CLIENT_ID?: string;
  readonly GOOGLE_OAUTH_CLIENT_SECRET?: string;
  /** Read only by the test site entry (testSite.ts). */
  readonly TEST_LOGIN_KEY?: string;
}

/**
 * Env-only secret setting keys (database settings table must never supply or store these).
 */
export const ENV_ONLY_SETTING_KEYS: ReadonlySet<string> = new Set([
  'line_channel_access_token',
  'line_channel_secret',
  'line_liff_id',
  'gemini_api_key',
  'yt_api_key',
  'admin_key',
  'session_secret',
  'cloudflare_turnstile_secret_key',
  'secondary_bot_token',
  'secondary_bot_storage',
  'google_oauth_client_id',
  'google_oauth_client_secret',
]);

/**
 * Env variable names that are forbidden from being written via /api/settings.
 */
export const ENV_ONLY_REQUEST_KEYS: ReadonlySet<string> = new Set([
  ...ENV_ONLY_SETTING_KEYS,
  'LINE_CHANNEL_ACCESS_TOKEN',
  'LINE_CHANNEL_SECRET',
  'LINE_LIFF_ID',
  'GEMINI_API_KEY',
  'ADMIN_KEY',
  'SESSION_SECRET',
  'CLOUDFLARE_TURNSTILE_SECRET_KEY',
  'SECONDARY_BOT_TOKEN',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'turnstile_secret_key',
  'TURNSTILE_SECRET_KEY',
]);

/**
 * Settings where a non-empty environment variable takes precedence over D1.
 */
const ENV_SETTING_PAIRS: ReadonlyArray<readonly [string, keyof WorkerEnv]> = [
  ['line_channel_access_token', 'LINE_CHANNEL_ACCESS_TOKEN'],
  ['line_channel_secret', 'LINE_CHANNEL_SECRET'],
  ['line_liff_id', 'LINE_LIFF_ID'],
  ['gemini_api_key', 'GEMINI_API_KEY'],
  ['admin_key', 'ADMIN_KEY'],
  ['session_secret', 'SESSION_SECRET'],
  ['cloudflare_turnstile_secret_key', 'CLOUDFLARE_TURNSTILE_SECRET_KEY'],
  ['line_group_id', 'LINE_GROUP_ID'],
  ['secondary_bot_enabled', 'SECONDARY_BOT_ENABLED'],
  ['secondary_bot_url', 'SECONDARY_BOT_URL'],
  ['secondary_bot_token', 'SECONDARY_BOT_TOKEN'],
];

export const ENV_SETTING_MAP: Readonly<Record<string, keyof WorkerEnv>> = Object.fromEntries(
  ENV_SETTING_PAIRS
);

/**
 * Settings where an environment variable serves only as a fallback when D1 has
 * no explicit value, so admin UI changes stored in D1 are never silently masked.
 */
const ENV_FALLBACK_SETTING_PAIRS: ReadonlyArray<readonly [string, keyof WorkerEnv]> = [
  ['site_url', 'SITE_URL'],
  ['weather_enabled', 'WEATHER_ENABLED'],
  ['weather_location', 'WEATHER_LOCATION'],
];

export const ENV_FALLBACK_SETTING_MAP: Readonly<Record<string, keyof WorkerEnv>> =
  Object.fromEntries(ENV_FALLBACK_SETTING_PAIRS);

export function readEnvString(env: WorkerEnv, key: keyof WorkerEnv): string {
  const val = env[key];
  return typeof val === 'string' ? val.trim() : '';
}

export function getEnvAdminUserIds(env: WorkerEnv): string[] {
  const raw = readEnvString(env, 'ADMIN_USER_IDS');
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const DEFAULT_LINE_CHANNEL_IDS = ['2011709555', '2011704805'] as const;

export function getAllowlistedLineChannelIds(env: WorkerEnv): string[] {
  const explicitRaw = readEnvString(env, 'LINE_ALLOWED_CHANNEL_IDS');
  const ids = new Set<string>();
  if (explicitRaw) {
    for (const part of explicitRaw.split(',')) {
      const trimmed = part.trim();
      if (trimmed) ids.add(trimmed);
    }
  } else {
    for (const id of DEFAULT_LINE_CHANNEL_IDS) {
      ids.add(id);
    }
  }
  const channelId = readEnvString(env, 'LINE_CHANNEL_ID');
  if (channelId) ids.add(channelId);
  const liffId = readEnvString(env, 'LINE_LIFF_ID');
  if (liffId) {
    const prefix = liffId.split('-')[0]?.trim();
    if (prefix) ids.add(prefix);
  }
  return Array.from(ids);
}
