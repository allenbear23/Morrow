/**
 * 副機器人獨立運行版設定存取層 (相容舊 Express 後端的 getSetting / setSetting 介面)。
 *
 * Cloudflare Workers 遷移後，原本的 server/config.js 已移除。
 * 此檔使用 Node.js 內建 node:sqlite 直接操作 server/database.sqlite 的 settings 表，
 * 若執行環境不支援 node:sqlite，則自動退回 JSON 檔案儲存 (server/.secondary-bot-settings.json)。
 */
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.SECONDARY_BOT_DB_PATH || path.join(__dirname, 'database.sqlite');
const FALLBACK_PATH = process.env.SECONDARY_BOT_SETTINGS_PATH || path.join(__dirname, '.secondary-bot-settings.json');

let sqliteDb = null;
let sqliteUnavailable = false;

function getSqliteDb() {
  if (sqliteDb) return sqliteDb;
  if (sqliteUnavailable) return null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(DB_PATH);
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );
      CREATE TABLE IF NOT EXISTS line_groups (
        group_id TEXT PRIMARY KEY,
        group_name TEXT,
        picture_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);
    sqliteDb = db;
    return db;
  } catch (err) {
    sqliteUnavailable = true;
    console.warn('[SecondaryBot][config] node:sqlite 不可用，改用 JSON 檔案儲存設定:', err.message);
    return null;
  }
}

function readFallback() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FALLBACK_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeFallback(data) {
  fs.writeFileSync(FALLBACK_PATH, JSON.stringify(data, null, 2));
}

async function getSetting(key) {
  const db = getSqliteDb();
  if (db) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    return row ? row.value : null;
  }
  const data = readFallback();
  return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
}

async function setSetting(key, value) {
  const db = getSqliteDb();
  if (db) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(String(key), value == null ? '' : String(value));
    return;
  }
  const data = readFallback();
  data[key] = value == null ? '' : String(value);
  writeFallback(data);
}

module.exports = { getSetting, setSetting, getSqliteDb };
