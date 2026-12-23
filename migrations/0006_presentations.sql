-- Presentation sessions ("每一次的報告") and student slide submissions stored purely in D1.
-- Binary slide files are split into base64 TEXT chunks (<= 750 KiB raw / ~1 MiB encoded)
-- in presentation_file_chunks so every row stays well below Cloudflare D1's 2 MB per-row limit.

CREATE TABLE IF NOT EXISTS presentations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'individual',
  presentation_date TEXT,
  due_at TEXT,
  allow_late INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',
  created_by_user_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS presentation_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  presentation_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  seat_number INTEGER,
  group_label TEXT NOT NULL DEFAULT '',
  members_text TEXT NOT NULL DEFAULT '',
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
  presented_order INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (presentation_id) REFERENCES presentations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS presentation_file_chunks (
  submission_id INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (submission_id, chunk_index),
  FOREIGN KEY (submission_id) REFERENCES presentation_submissions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_presentations_status_date
  ON presentations(status, presentation_date, created_at);
CREATE INDEX IF NOT EXISTS idx_presentation_submissions_pres
  ON presentation_submissions(presentation_id, seat_number, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_presentation_submissions_pres_user
  ON presentation_submissions(presentation_id, user_id);
