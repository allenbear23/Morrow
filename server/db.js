const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const defaultPath = path.resolve(__dirname, 'database.sqlite');
const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : defaultPath;

const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(dbPath);

// 啟用 WAL 模式以提升效能
db.pragma('journal_mode = WAL');

// 初始化資料庫綱要
db.exec(`
  CREATE TABLE IF NOT EXISTS schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT DEFAULT 'course', -- course=課程, exam=考試, homework=作業, bring=帶東西, other=其他
    day_of_week INTEGER, -- 1=週一, 2=週二, ..., 7=週日
    start_time TEXT NOT NULL, -- HH:mm
    end_time TEXT NOT NULL,   -- HH:mm
    location TEXT,
    instructor TEXT,
    color TEXT DEFAULT '#4F46E5',
    note TEXT,
    is_recurring INTEGER DEFAULT 1, -- 1: 每週重複, 0: 單次行程
    specific_date TEXT,            -- YYYY-MM-DD
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS todos (
    key TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS line_groups (
    group_id TEXT PRIMARY KEY,
    group_name TEXT,
    picture_url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS admin_users (
    user_id TEXT PRIMARY KEY,
    user_name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    is_admin INTEGER DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    display_name TEXT,
    picture_url TEXT,
    is_admin INTEGER DEFAULT 0,
    is_env_admin INTEGER DEFAULT 0,
    last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// 自動遷移 category 欄位 (若先前建立之資料表尚未包含)
try {
  db.exec("ALTER TABLE schedules ADD COLUMN category TEXT DEFAULT 'course'");
} catch (e) {
  // 欄位已存在則忽略
}

// 初始化管理員種子 (自環境變數 ADMIN_USER_IDS 匯入，逗號分隔 LINE userId)
try {
  const seedAdminIds = (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(s => /^U[0-9a-fA-F-]{4,}$/.test(s));
  const seedStmt = db.prepare(
    `INSERT OR IGNORE INTO admin_users (user_id, user_name) VALUES (?, '')`
  );
  const seedTx = db.transaction((ids) => {
    for (const id of ids) seedStmt.run(id);
  });
  seedTx(seedAdminIds);
} catch (e) {}

// 清除舊的名稱式管理員記錄 (名稱不再作為管理員身分依據)
try {
  db.prepare(`DELETE FROM admin_users WHERE user_id NOT LIKE 'U%'`).run();
} catch (e) {}

// 初始化已知的預設目標群組
try {
  db.prepare(`
    INSERT OR IGNORE INTO line_groups (group_id, group_name)
    VALUES ('C564521f67b22a69898f091bfe27a9a26', '林祺倫')
  `).run();
} catch (e) {}

// 預設設定
const defaultSettings = [
  { key: 'line_channel_access_token', value: '' },
  { key: 'line_group_id', value: 'C564521f67b22a69898f091bfe27a9a26' },
  { key: 'remind_time', value: '17:00' }, // 每日提醒時間 (HH:mm)
  { key: 'is_active', value: '1' }         // 是否啟用自動提醒
];

const insertSetting = db.prepare(`
  INSERT OR IGNORE INTO settings (key, value) VALUES (@key, @value)
`);

for (const setting of defaultSettings) {
  insertSetting.run(setting);
}

try {
  db.prepare(`UPDATE settings SET value = 'C564521f67b22a69898f091bfe27a9a26' WHERE key = 'line_group_id' AND (value IS NULL OR value = '')`).run();
} catch (e) {}

module.exports = db;
