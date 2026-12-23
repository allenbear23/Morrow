-- Integrated Song Request system (lightweight, single-room, Cloudflare D1).
-- Intentionally omits Redis, AI DJ, danmaku, marquee, TTS, and multi-room tables
-- so pages stay fast and D1 reads stay minimal via music_settings.version.

CREATE TABLE IF NOT EXISTS music_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id TEXT NOT NULL,
  title TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  thumbnail TEXT NOT NULL DEFAULT '',
  requester_id TEXT NOT NULL DEFAULT '',
  requester_name TEXT NOT NULL DEFAULT '',
  requester_picture TEXT NOT NULL DEFAULT '',
  votes INTEGER NOT NULL DEFAULT 0,
  voted_ids TEXT NOT NULL DEFAULT '[]',
  vote_started_at INTEGER,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS music_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id TEXT NOT NULL,
  title TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  thumbnail TEXT NOT NULL DEFAULT '',
  requester_id TEXT NOT NULL DEFAULT '',
  requester_name TEXT NOT NULL DEFAULT '',
  played_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS music_songs (
  video_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  thumbnail TEXT NOT NULL DEFAULT '',
  request_count INTEGER NOT NULL DEFAULT 0,
  last_requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS music_users (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  picture_url TEXT NOT NULL DEFAULT '',
  request_count INTEGER NOT NULL DEFAULT 0,
  banned_until INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS music_banned_words (
  word TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS music_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  skip_threshold INTEGER NOT NULL DEFAULT 3,
  vote_timeout_sec INTEGER NOT NULL DEFAULT 60,
  volume INTEGER NOT NULL DEFAULT 100,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO music_settings (id, skip_threshold, vote_timeout_sec, volume, version)
VALUES (1, 3, 60, 100, 1);

CREATE INDEX IF NOT EXISTS idx_music_queue_sort ON music_queue(sort_order ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_music_queue_video ON music_queue(video_id);
CREATE INDEX IF NOT EXISTS idx_music_history_played ON music_history(id DESC);
CREATE INDEX IF NOT EXISTS idx_music_songs_count ON music_songs(request_count DESC);
CREATE INDEX IF NOT EXISTS idx_music_users_count ON music_users(request_count DESC);
CREATE INDEX IF NOT EXISTS idx_music_users_banned ON music_users(banned_until);
