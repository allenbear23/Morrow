require('dotenv').config();
const db = require('./db');

// Credentials are read only from environment variables: any value stored in the
// settings table for these keys is ignored, so rotating a key in the environment
// can never leave a stale copy that quietly takes over.
const ENV_ONLY_ENTRIES = [
  ['line_channel_access_token', 'LINE_CHANNEL_ACCESS_TOKEN'],
  ['line_channel_secret', 'LINE_CHANNEL_SECRET'],
  ['line_liff_id', 'LINE_LIFF_ID'],
  ['gemini_api_key', 'GEMINI_API_KEY']
];
const ENV_ONLY_KEYS = new Set(ENV_ONLY_ENTRIES.map(([key]) => key));

const ENV_MAP = {
  ...Object.fromEntries(ENV_ONLY_ENTRIES),
  line_group_id: 'LINE_GROUP_ID',
  remind_time: 'LINE_REMIND_TIME',
  is_active: 'LINE_IS_ACTIVE',
  site_url: 'SITE_URL',
  weather_enabled: 'WEATHER_ENABLED',
  weather_location: 'WEATHER_LOCATION',
  secondary_bot_url: 'SECONDARY_BOT_URL',
  secondary_bot_target: 'SECONDARY_BOT_TARGET',
  secondary_bot_enabled: 'SECONDARY_BOT_ENABLED'
};

let cachedSettings = null;
let cachedSettingsTime = 0;
const CACHE_TTL_MS = 30 * 1000; // 30 秒快取

function invalidateSettingsCache() {
  cachedSettings = null;
  cachedSettingsTime = 0;
}

async function getSetting(key) {
  const envKey = ENV_MAP[key];
  if (envKey && process.env[envKey] !== undefined && process.env[envKey] !== '') {
    return process.env[envKey];
  }
  if (ENV_ONLY_KEYS.has(key)) return null;
  const all = await getSettings();
  if (all && all[key] !== undefined && all[key] !== null && all[key] !== '') {
    return all[key];
  }
  if (key === 'site_url') return 'https://smartreminder-cwaw.onrender.com';
  if (key === 'weather_enabled') return '1';
  if (key === 'weather_location') return '臺北市';
  return null;
}

async function getSettings() {
  const now = Date.now();
  if (cachedSettings && (now - cachedSettingsTime < CACHE_TTL_MS)) {
    return { ...cachedSettings };
  }

  const rows = await db.all('SELECT key, value FROM settings');
  const settings = {};
  rows.forEach(r => {
    if (!ENV_ONLY_KEYS.has(r.key)) settings[r.key] = r.value;
  });
  for (const [key, envKey] of Object.entries(ENV_MAP)) {
    if (process.env[envKey] !== undefined && process.env[envKey] !== '') {
      settings[key] = process.env[envKey];
      settings[`${key}_from_env`] = true;
    }
  }
  cachedSettings = settings;
  cachedSettingsTime = now;
  return { ...settings };
}

async function setSetting(key, value) {
  const strVal = String(value);
  await db.run(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, strVal]
  );
  invalidateSettingsCache();
  return strVal;
}

module.exports = { getSetting, getSettings, setSetting, invalidateSettingsCache, ENV_MAP, ENV_ONLY_KEYS };