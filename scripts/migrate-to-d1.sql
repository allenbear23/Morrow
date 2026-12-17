-- SmartReminder SQLite → Cloudflare D1 遷移腳本
-- 來源: server/db.js applySqliteSchema()
-- 執行順序: 依序執行各區塊，確認無誤後再執行下一區塊
-- 使用方式: wrangler d1 execute smartreminder-db --file=./scripts/migrate-to-d1.sql

-- ============================================
-- 1. 核心表格 (無外鍵相依)
-- ============================================

-- 系統設定
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- 管理員帳號
CREATE TABLE IF NOT EXISTS admin_users (
  user_id TEXT PRIMARY KEY,
  user_name TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- LINE 群組
CREATE TABLE IF NOT EXISTS line_groups (
  group_id TEXT PRIMARY KEY,
  group_name TEXT,
  picture_url TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- ============================================
-- 2. 使用者相關表格
-- ============================================

-- 使用者基本資料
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

CREATE INDEX IF NOT EXISTS idx_users_seat_number ON users(seat_number);

-- 登入 Session
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_admin INTEGER DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- ============================================
-- 3. 業務資料表格
-- ============================================

-- 課表/行程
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

CREATE INDEX IF NOT EXISTS idx_schedules_day_of_week ON schedules(day_of_week);

-- 待辦事項 (JSON 存儲)
CREATE TABLE IF NOT EXISTS todos (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 座號提醒設定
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

CREATE INDEX IF NOT EXISTS idx_seat_reminders_is_active ON seat_reminders(is_active);

-- 貢獻分數記錄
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

CREATE INDEX IF NOT EXISTS idx_contributions_user_id ON contributions(user_id);
CREATE INDEX IF NOT EXISTS idx_contributions_created_at ON contributions(created_at);

-- LINE 推播日誌
CREATE TABLE IF NOT EXISTS line_push_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT,
  message_type TEXT DEFAULT 'push',
  status TEXT DEFAULT 'success',
  error_message TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_line_push_logs_created_at ON line_push_logs(created_at);

-- ============================================
-- 4. 種子資料 (環境變數管理員)
-- ============================================

-- 注意: 實際部署時請替換為真實的 LINE User MID (U開頭)
-- 此處僅示範格式，實際值從 ADMIN_USER_IDS 環境變數注入
-- INSERT OR IGNORE INTO admin_users (user_id, user_name) VALUES 
--   ('Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', 'Admin Name'),
--   ('Uyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy', 'Another Admin');

-- 預設目標群組 (請替換為真實群組 ID)
-- INSERT OR IGNORE INTO line_groups (group_id, group_name) VALUES
--   ('Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', '預設群組名稱');

-- ============================================
-- 5. 預設設定值
-- ============================================

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('secondary_bot_enabled', '0'),
  ('seat_reminder_duty_time', '07:30'),
  ('seat_reminder_sweep_time', '14:45'),
  ('seat_reminder_duty_days', '1,2,3,4,5'),
  ('seat_reminder_sweep_days', '1,2,3,4,5'),
  ('seat_reminder_duty_mode', 'order'),
  ('seat_reminder_duty_count', '1'),
  ('seat_reminder_duty_min', '1'),
  ('seat_reminder_duty_max', '45'),
  ('seat_reminder_duty_exclude', ''),
  ('seat_reminder_sweep_mode', 'group'),
  ('seat_reminder_sweep_count', '1'),
  ('seat_reminder_sweep_min', '1'),
  ('seat_reminder_sweep_max', '45'),
  ('seat_reminder_sweep_exclude', ''),
  ('line_group_id', ''),
  ('admin_token', '');

-- ============================================
-- 6. Schema 版本記錄 (供遷移工具使用)
-- ============================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  description TEXT
);

INSERT OR IGNORE INTO schema_migrations (version, description) VALUES
  ('1.0.0', 'Initial schema from SQLite');

-- ============================================
-- 驗證查詢 (執行後確認)
-- ============================================

-- SELECT 'settings' as table_name, count(*) as rows FROM settings
-- UNION ALL SELECT 'admin_users', count(*) FROM admin_users
-- UNION ALL SELECT 'line_groups', count(*) FROM line_groups
-- UNION ALL SELECT 'users', count(*) FROM users
-- UNION ALL SELECT 'sessions', count(*) FROM sessions
-- UNION ALL SELECT 'schedules', count(*) FROM schedules
-- UNION ALL SELECT 'todos', count(*) FROM todos
-- UNION ALL SELECT 'seat_reminders', count(*) FROM seat_reminders
-- UNION ALL SELECT 'contributions', count(*) FROM contributions
-- UNION ALL SELECT 'line_push_logs', count(*) FROM line_push_logs
-- UNION ALL SELECT 'schema_migrations', count(*) FROM schema_migrations;

-- 確認索引存在
-- SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%';