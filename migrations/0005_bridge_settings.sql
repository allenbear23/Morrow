-- Dedicated storage for the external bridge (LINE credentials/state) so it can
-- persist across restarts on hosts without a persistent disk.
-- This table is separate from settings on purpose: bridge secrets such as
-- secondary_bot_token must never be stored in the settings table.

CREATE TABLE IF NOT EXISTS bridge_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
