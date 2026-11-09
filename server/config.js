require('dotenv').config();
const db = require('./db');

const ENV_MAP = {
  line_channel_access_token: 'LINE_CHANNEL_ACCESS_TOKEN',
  line_channel_secret: 'LINE_CHANNEL_SECRET',
  line_group_id: 'LINE_GROUP_ID',
  line_liff_id: 'LINE_LIFF_ID',
  remind_time: 'LINE_REMIND_TIME',
  is_active: 'LINE_IS_ACTIVE',
  site_url: 'SITE_URL',
  weather_enabled: 'WEATHER_ENABLED',
  weather_location: 'WEATHER_LOCATION',
  secondary_bot_url: 'SECONDARY_BOT_URL',
  secondary_bot_target: 'SECONDARY_BOT_TARGET',
  secondary_bot_enabled: 'SECONDARY_BOT_ENABLED'
};

async function getSetting(key) {
  const envKey = ENV_MAP[key];
  if (envKey && process.env[envKey] !== undefined && process.env[envKey] !== '') {
    return process.env[envKey];
  }
  const row = await db.get('SELECT value FROM settings WHERE key = ?', [key]);
  if (row && row.value !== undefined && row.value !== null && row.value !== '') return row.value;
  if (key === 'site_url') return 'https://smartreminder-cwaw.onrender.com';
  if (key === 'weather_enabled') return '1';
  if (key === 'weather_location') return '臺北市';
  return null;
}

async function getSettings() {
  const rows = await db.all('SELECT key, value FROM settings');
  const settings = {};
  rows.forEach(r => { settings[r.key] = r.value; });
  for (const [key, envKey] of Object.entries(ENV_MAP)) {
    if (process.env[envKey] !== undefined && process.env[envKey] !== '') {
      settings[key] = process.env[envKey];
      settings[`${key}_from_env`] = true;
    }
  }
  return settings;
}

async function setSetting(key, value) {
  const strVal = String(value);
  await db.run(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, strVal]
  );
  return strVal;
}

module.exports = { getSetting, getSettings, setSetting, ENV_MAP };