-- Classroom Desk time-limited access keys and unassigned direct ("quick") slide uploads.
-- Quick slides are stored with the same chunked base64 D1 layout (<= 750 KiB raw / chunk)
-- so students can upload slides immediately without picking a presentation session,
-- sorted strictly by upload order (created_at ASC, id ASC).

CREATE TABLE IF NOT EXISTS classroom_access_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_hash TEXT NOT NULL UNIQUE,
  key_hint TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS quick_slides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  seat_number INTEGER,
  title TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  submission_type TEXT NOT NULL DEFAULT 'file',
  link_url TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  file_mime TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  file_cleared INTEGER NOT NULL DEFAULT 0,
  presented INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS quick_slide_chunks (
  slide_id INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (slide_id, chunk_index),
  FOREIGN KEY (slide_id) REFERENCES quick_slides(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_classroom_access_keys_expires
  ON classroom_access_keys(expires_at, revoked_at);
CREATE INDEX IF NOT EXISTS idx_quick_slides_created
  ON quick_slides(created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_quick_slides_user
  ON quick_slides(user_id, created_at ASC, id ASC);
