-- Google Classroom read-only OAuth connection, course toggles, and cached coursework/announcements
-- used by Mo AI for automatic timetable task ingestion and student Q&A.

CREATE TABLE IF NOT EXISTS google_classroom_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  account_email TEXT NOT NULL DEFAULT '',
  encrypted_access_token TEXT NOT NULL DEFAULT '',
  encrypted_refresh_token TEXT NOT NULL DEFAULT '',
  token_expires_at INTEGER NOT NULL DEFAULT 0,
  scope TEXT NOT NULL DEFAULT '',
  connected_at INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS google_classroom_courses (
  course_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  section TEXT NOT NULL DEFAULT '',
  description_heading TEXT NOT NULL DEFAULT '',
  alternate_link TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS google_classroom_items (
  item_key TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  course_name TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('coursework', 'announcement')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  due_time TEXT,
  alternate_link TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  todo_synced INTEGER NOT NULL DEFAULT 0,
  synced_task_count INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_gc_items_course_type
  ON google_classroom_items(course_id, item_type);

CREATE INDEX IF NOT EXISTS idx_gc_items_due_updated
  ON google_classroom_items(due_date, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_gc_items_todo_synced
  ON google_classroom_items(todo_synced, fetched_at DESC);
