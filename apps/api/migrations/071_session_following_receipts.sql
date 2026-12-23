-- SES-008 (ADR 022 option B): a receipt that follows the sign-in. For these
-- receipts expires_at is the moment the session ends if nothing more happens
-- (idle limit) and moves forward while the person is active, never past
-- absolute_expires_at. A NULL means a v0.1 receipt, which never moves.
-- Expand-only: every existing query keeps reading expires_at, and the previous
-- release treats a moved receipt as one that ends at its last recorded value.
ALTER TABLE peer_session_receipts ADD COLUMN IF NOT EXISTS absolute_expires_at timestamptz;
ALTER TABLE peer_session_receipts DROP CONSTRAINT IF EXISTS peer_session_receipts_absolute_expiry_check;
ALTER TABLE peer_session_receipts ADD CONSTRAINT peer_session_receipts_absolute_expiry_check
  CHECK (absolute_expires_at IS NULL OR expires_at <= absolute_expires_at);
INSERT INTO schema_migrations(version) VALUES ('071_session_following_receipts') ON CONFLICT (version) DO NOTHING;
