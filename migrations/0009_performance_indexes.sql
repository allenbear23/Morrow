-- Additive performance indexes for high-frequency D1 queries.
-- Index-only migration: zero table or column alterations, 100% compatible with
-- existing production D1 schema and data.

CREATE INDEX IF NOT EXISTS idx_presentation_submissions_user_id
  ON presentation_submissions(user_id);

CREATE INDEX IF NOT EXISTS idx_contributions_user_created_id
  ON contributions(user_id, created_at DESC, id DESC);
