-- Rolling buffer of recent text messages observed in the class LINE group
-- so Mo can answer questions with recent conversation context.
-- Automatically pruned to the latest 30 messages per group.
CREATE TABLE IF NOT EXISTS line_group_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '同學',
  role TEXT NOT NULL DEFAULT 'user',
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_line_group_messages_group_id_id
  ON line_group_messages(group_id, id DESC);
