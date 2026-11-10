require('dotenv').config();
const path = require('path');
const fs = require('fs');

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();

/**
 * 資料層：支援兩種後端
 * - 設定 DATABASE_URL → Supabase Postgres (pg)
 * - 未設定 → SQLite (better-sqlite3) 供本機開發/測試
 * 對外一律提供 async API：db.all / db.get / db.run / db.exec / db.transaction
 */

let mode = 'sqlite';
if (DATABASE_URL) {
  mode = 'pg';
}

// ---------- SQLite 分支 ----------
if (mode === 'sqlite') {
  const Database = require('better-sqlite3');
  const defaultPath = path.resolve(__dirname, 'database.sqlite');
  const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : defaultPath;

  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('cache_size = -64000');
  sqlite.pragma('temp_store = MEMORY');

  function applySqliteSchema() {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT DEFAULT 'course',
        day_of_week INTEGER,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        location TEXT,
        instructor TEXT,
        color TEXT DEFAULT '#4F46E5',
        note TEXT,
        is_recurring INTEGER DEFAULT 1,
        specific_date TEXT,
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
        seat_number INTEGER,
        picture_url TEXT,
        is_admin INTEGER DEFAULT 0,
        is_env_admin INTEGER DEFAULT 0,
        last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS seat_reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        content TEXT,
        mode TEXT DEFAULT 'order',
        count_per_time INTEGER DEFAULT 1,
        seat_min INTEGER DEFAULT 1,
        seat_max INTEGER DEFAULT 45,
        exclude_seats TEXT DEFAULT '',
        schedule_time TEXT DEFAULT '07:30',
        schedule_days TEXT DEFAULT '1,2,3,4,5',
        send_format TEXT DEFAULT 'text',
        current_state TEXT DEFAULT '{}',
        is_active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS contributions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        display_name TEXT DEFAULT '',
        seat_number INTEGER,
        category TEXT DEFAULT 'other',
        points INTEGER DEFAULT 1,
        task_key TEXT NOT NULL,
        created_at TEXT
      );

      CREATE TABLE IF NOT EXISTS line_push_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        target_id TEXT,
        message_type TEXT DEFAULT 'push',
        status TEXT DEFAULT 'success',
        error_message TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_contributions_user_id ON contributions(user_id);
      CREATE INDEX IF NOT EXISTS idx_contributions_created_at ON contributions(created_at);
      CREATE INDEX IF NOT EXISTS idx_line_push_logs_created_at ON line_push_logs(created_at);
      CREATE INDEX IF NOT EXISTS idx_users_seat_number ON users(seat_number);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_seat_reminders_is_active ON seat_reminders(is_active);
      CREATE INDEX IF NOT EXISTS idx_schedules_day_of_week ON schedules(day_of_week);
    `);

    try {
      sqlite.exec("ALTER TABLE schedules ADD COLUMN category TEXT DEFAULT 'course'");
    } catch (e) {}
    try {
      sqlite.exec("ALTER TABLE users ADD COLUMN seat_number INTEGER");
    } catch (e) {}
    try {
      sqlite.exec("ALTER TABLE seat_reminders ADD COLUMN send_format TEXT DEFAULT 'text'");
    } catch (e) {}

    // 種子：環境變數管理員
    const seedAdminIds = (process.env.ADMIN_USER_IDS || '')
      .split(',')
      .map(s => s.trim())
      .filter(s => /^U[0-9a-fA-F-]{4,}$/.test(s));
    const seedStmt = sqlite.prepare(
      `INSERT OR IGNORE INTO admin_users (user_id, user_name) VALUES (?, '')`
    );
    const seedTx = sqlite.transaction((ids) => {
      for (const id of ids) seedStmt.run(id);
    });
    seedTx(seedAdminIds);

    // 清除舊的名稱式管理員記錄
    try {
      sqlite.prepare(`DELETE FROM admin_users WHERE user_id NOT LIKE 'U%'`).run();
    } catch (e) {}

    // 預設目標群組
    try {
      sqlite.prepare(`
        INSERT OR IGNORE INTO line_groups (group_id, group_name)
        VALUES ('C564521f67b22a69898f091bfe27a9a26', '林祺倫')
      `).run();
    } catch (e) {}

    // 預設設定
    const defaultSettings = [
      { key: 'line_channel_access_token', value: '' },
      { key: 'line_group_id', value: 'C564521f67b22a69898f091bfe27a9a26' },
      { key: 'remind_time', value: '15:00' },
      { key: 'is_active', value: '1' }
    ];
    const insertSetting = sqlite.prepare(`
      INSERT OR IGNORE INTO settings (key, value) VALUES (@key, @value)
    `);
    for (const setting of defaultSettings) {
      insertSetting.run(setting);
    }
    try {
      sqlite.prepare(`UPDATE settings SET value = 'C564521f67b22a69898f091bfe27a9a26' WHERE key = 'line_group_id' AND (value IS NULL OR value = '')`).run();
    } catch (e) {}
  }

  applySqliteSchema();

  // 將 `?` 佔位符轉為 better-sqlite3 慣用帶參數陣列
  const api = {
    mode,
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) || null;
    },
    async run(sql, params = []) {
      const res = sqlite.prepare(sql).run(...params);
      return { changes: res.changes, lastId: res.lastInsertRowid };
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { changes: 0 };
    },
    async transaction(fn) {
      const runTx = sqlite.transaction((done) => {
        const txApi = {
          async all(sql, params = []) { return sqlite.prepare(sql).all(...params); },
          async get(sql, params = []) { return sqlite.prepare(sql).get(...params) || null; },
          async run(sql, params = []) {
            const r = sqlite.prepare(sql).run(...params);
            return { changes: r.changes, lastId: r.lastInsertRowid };
          }
        };
        return done(txApi);
      });
      return runTx(fn);
    }
  };
  module.exports = api;
} else {
  // ---------- Postgres (Supabase) 分支 ----------
  const { Pool } = require('pg');

  const pool = new Pool({
    connectionString: DATABASE_URL,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: false }
  });

  // 將 SQL 字串中的 `?` 依序轉為 Postgres 的 $1, $2, ...
  function toPgSql(sql) {
    let idx = 0;
    return sql.replace(/\?/g, () => `$${++idx}`);
  }

  async function applyPgSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schedules (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT DEFAULT 'course',
        day_of_week INTEGER,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        location TEXT,
        instructor TEXT,
        color TEXT DEFAULT '#4F46E5',
        note TEXT,
        is_recurring INTEGER DEFAULT 1,
        specific_date TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS todos (
        key TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS line_groups (
        group_id TEXT PRIMARY KEY,
        group_name TEXT,
        picture_url TEXT,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS admin_users (
        user_id TEXT PRIMARY KEY,
        user_name TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        is_admin INTEGER DEFAULT 0,
        expires_at BIGINT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        display_name TEXT,
        seat_number INTEGER,
        picture_url TEXT,
        is_admin INTEGER DEFAULT 0,
        is_env_admin INTEGER DEFAULT 0,
        last_seen TIMESTAMPTZ DEFAULT now(),
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS seat_reminders (
        id BIGSERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT,
        mode TEXT DEFAULT 'order',
        count_per_time INTEGER DEFAULT 1,
        seat_min INTEGER DEFAULT 1,
        seat_max INTEGER DEFAULT 45,
        exclude_seats TEXT DEFAULT '',
        schedule_time TEXT DEFAULT '07:30',
        schedule_days TEXT DEFAULT '1,2,3,4,5',
        send_format TEXT DEFAULT 'text',
        current_state TEXT DEFAULT '{}',
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS contributions (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        display_name TEXT DEFAULT '',
        seat_number INTEGER,
        category TEXT DEFAULT 'other',
        points INTEGER DEFAULT 1,
        task_key TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS line_push_logs (
        id BIGSERIAL PRIMARY KEY,
        target_id TEXT,
        message_type TEXT DEFAULT 'push',
        status TEXT DEFAULT 'success',
        error_message TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS idx_contributions_user_id ON contributions(user_id);
      CREATE INDEX IF NOT EXISTS idx_contributions_created_at ON contributions(created_at);
      CREATE INDEX IF NOT EXISTS idx_line_push_logs_created_at ON line_push_logs(created_at);
      CREATE INDEX IF NOT EXISTS idx_users_seat_number ON users(seat_number);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_seat_reminders_is_active ON seat_reminders(is_active);
      CREATE INDEX IF NOT EXISTS idx_schedules_day_of_week ON schedules(day_of_week);
    `);

    try {
      await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS seat_number INTEGER');
    } catch (e) {}
    try {
      await pool.query("ALTER TABLE seat_reminders ADD COLUMN IF NOT EXISTS send_format TEXT DEFAULT 'text'");
    } catch (e) {}

    // 種子：環境變數管理員
    const seedAdminIds = (process.env.ADMIN_USER_IDS || '')
      .split(',')
      .map(s => s.trim())
      .filter(s => /^U[0-9a-fA-F-]{4,}$/.test(s));
    for (const id of seedAdminIds) {
      await pool.query(
        toPgSql(`INSERT INTO admin_users (user_id, user_name) VALUES (?, '') ON CONFLICT (user_id) DO NOTHING`),
        [id]
      );
    }

    // 清除舊的名稱式管理員記錄
    await pool.query(`DELETE FROM admin_users WHERE user_id NOT LIKE 'U%'`);

    // 預設目標群組
    await pool.query(
      `INSERT INTO line_groups (group_id, group_name) VALUES ('C564521f67b22a69898f091bfe27a9a26', '林祺倫') ON CONFLICT (group_id) DO NOTHING`
    );

    // 預設設定
    const defaultSettings = [
      { key: 'line_channel_access_token', value: '' },
      { key: 'line_group_id', value: 'C564521f67b22a69898f091bfe27a9a26' },
      { key: 'remind_time', value: '15:00' },
      { key: 'is_active', value: '1' }
    ];
    for (const setting of defaultSettings) {
      await pool.query(
        toPgSql(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`),
        [setting.key, setting.value]
      );
    }
    await pool.query(
      `UPDATE settings SET value = 'C564521f67b22a69898f091bfe27a9a26' WHERE key = 'line_group_id' AND (value IS NULL OR value = '')`
    );
  }

  const api = {
    mode,
    async all(sql, params = []) {
      const res = await pool.query(toPgSql(sql), params);
      return res.rows;
    },
    async get(sql, params = []) {
      const res = await pool.query(toPgSql(sql), params);
      return res.rows[0] || null;
    },
    async run(sql, params = []) {
      let finalSql = sql;
      if (/^\s*insert\s+into/i.test(finalSql) && !/returning/i.test(finalSql)) {
        finalSql += ' RETURNING *';
      }
      const res = await pool.query(toPgSql(finalSql), params);
      const row0 = res.rows && res.rows[0];
      return { changes: res.rowCount, lastId: row0 ? (row0.id !== undefined ? row0.id : (row0.user_id || row0[Object.keys(row0)[0]])) : null };
    },
    async exec(sql) {
      const res = await pool.query(sql);
      return { changes: res.rowCount };
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const txApi = {
          async all(sql, params = []) { const r = await client.query(toPgSql(sql), params); return r.rows; },
          async get(sql, params = []) { const r = await client.query(toPgSql(sql), params); return r.rows[0] || null; },
          async run(sql, params = []) {
            let finalSql = sql;
            if (/^\s*insert\s+into/i.test(finalSql) && !/returning/i.test(finalSql)) {
              finalSql += ' RETURNING *';
            }
            const r = await client.query(toPgSql(finalSql), params);
            const row0 = r.rows && r.rows[0];
            return { changes: r.rowCount, lastId: row0 ? (row0.id !== undefined ? row0.id : (row0.user_id || row0[Object.keys(row0)[0]])) : null };
          }
        };
        const result = await fn(txApi);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  };

  applyPgSchema().catch((err) => {
    console.error('[DB] Postgres schema 初始化失敗:', err.message);
  });

  module.exports = api;
}