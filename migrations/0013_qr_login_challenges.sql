-- Short-lived QR code login challenges allowing an authenticated admin on mobile
-- to approve login (full admin session or time-limited classroom desk access)
-- on an unauthenticated computer browser without typing a password or passkey.
CREATE TABLE IF NOT EXISTS qr_login_challenges (
  id TEXT PRIMARY KEY,
  claim_secret_hash TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT 'admin',
  status TEXT NOT NULL DEFAULT 'pending',
  approved_by_user_id TEXT NOT NULL DEFAULT '',
  approved_by_name TEXT NOT NULL DEFAULT '',
  grant_mode TEXT NOT NULL DEFAULT '',
  grant_ttl_minutes INTEGER NOT NULL DEFAULT 120,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  consumed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_qr_login_expires ON qr_login_challenges(expires_at);
