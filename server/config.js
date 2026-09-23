require('dotenv').config();
const db = require('./db');

const ENV_MAP = {
  line_channel_access_token: 'LINE_CHANNEL_ACCESS_TOKEN',
  line_group_id: 'LINE_GROUP_ID',
  line_liff_id: 'LINE_LIFF_ID',
  remind_time: 'LINE_REMIND_TIME',
  is_active: 'LINE_IS_ACTIVE'
};

function getSetting(key) {
  const envKey = ENV_MAP[key];
  if (envKey && process.env[envKey] !== undefined && process.env[envKey] !== '') {
    return process.env[envKey];
  }
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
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

module.exports = { getSetting, getSettings, ENV_MAP };