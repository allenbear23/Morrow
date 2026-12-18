-- Observed membership of the class LINE group, updated from signed LINE webhooks.
-- LINE login and authenticated sessions for non-admin users require an active row
-- for the configured class group (line_group_id).

CREATE TABLE IF NOT EXISTS line_group_members (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT,
  picture_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_line_group_members_user_id
  ON line_group_members(user_id);
