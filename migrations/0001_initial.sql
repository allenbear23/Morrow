-- Morrow Cloudflare D1 initial schema
-- Pure SQLite / D1 DDL with zero hardcoded student names, group IDs, or secrets.
-- Preserves secondary_bot_* settings keys as a reserved boundary for external secondary bot integration.

CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'course',
  day_of_week INTEGER,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  location TEXT,
  instructor TEXT,
  color TEXT NOT NULL DEFAULT '#4F46E5',
  note TEXT,
  is_recurring INTEGER NOT NULL DEFAULT 1,
  specific_date TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS todos (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS line_groups (
  group_id TEXT PRIMARY KEY,
  group_name TEXT,
  picture_url TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_users (
  user_id TEXT PRIMARY KEY,
  user_name TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  display_name TEXT,
  seat_number INTEGER,
  picture_url TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  is_env_admin INTEGER NOT NULL DEFAULT 0,
  last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS seat_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'order',
  count_per_time INTEGER NOT NULL DEFAULT 1,
  seat_min INTEGER NOT NULL DEFAULT 1,
  seat_max INTEGER NOT NULL DEFAULT 45,
  exclude_seats TEXT NOT NULL DEFAULT '',
  schedule_time TEXT NOT NULL DEFAULT '07:30',
  schedule_days TEXT NOT NULL DEFAULT '1,2,3,4,5',
  send_format TEXT NOT NULL DEFAULT 'text',
  current_state TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS contributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  seat_number INTEGER,
  category TEXT NOT NULL DEFAULT 'other',
  points INTEGER NOT NULL DEFAULT 1,
  task_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS line_push_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT,
  message_type TEXT NOT NULL DEFAULT 'push',
  status TEXT NOT NULL DEFAULT 'success',
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS pending_tasks (
  id TEXT PRIMARY KEY,
  tasks_json TEXT NOT NULL,
  raw_text TEXT NOT NULL DEFAULT '',
  source_group_id TEXT,
  created_by_user_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes sized to eliminate full-table scans under D1 free-tier read budgets
CREATE INDEX IF NOT EXISTS idx_schedules_day_of_week ON schedules(day_of_week);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_users_seat_number ON users(seat_number);
CREATE INDEX IF NOT EXISTS idx_seat_reminders_is_active ON seat_reminders(is_active);
CREATE INDEX IF NOT EXISTS idx_contributions_user_id ON contributions(user_id);
CREATE INDEX IF NOT EXISTS idx_contributions_created_at ON contributions(created_at);
CREATE INDEX IF NOT EXISTS idx_line_push_logs_created_at ON line_push_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_pending_tasks_expires_at ON pending_tasks(expires_at);

-- Safe, non-sensitive default runtime settings (secrets belong in Wrangler Secrets only)
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('remind_time', '18:00'),
  ('is_active', '1'),
  ('line_group_id', ''),
  ('weather_enabled', '1'),
  ('weather_location', '臺北市'),
  ('site_url', ''),
  ('secondary_bot_enabled', '0'),
  ('secondary_bot_target', ''),
  ('secondary_bot_url', ''),
  ('secondary_bot_token', ''),
  ('secondary_bot_storage', '');

INSERT OR IGNORE INTO todos (key, data) VALUES ('all', '{}');
