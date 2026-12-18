-- DAT-001: a person asks to delete their AccessLobby account; an identity
-- operator completes or declines the request in the console within 30 days,
-- following docs/runbooks/account-deletion.md. Completing it suspends the
-- person and ends their sessions in the same transaction; the sign-in account
-- is removed by the operator in the private sign-in console. Additive only.
CREATE TABLE IF NOT EXISTS account_deletion_requests (
  id uuid PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('requested', 'cancelled', 'completed', 'declined')),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  reference text CHECK (reference IS NULL OR reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  CHECK ((status = 'requested') = (closed_at IS NULL)),
  CHECK ((status IN ('completed', 'declined')) = (closed_by IS NOT NULL AND reference IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS account_deletion_requests_one_open
  ON account_deletion_requests(person_id) WHERE status = 'requested';
CREATE INDEX IF NOT EXISTS account_deletion_requests_queue
  ON account_deletion_requests(status, requested_at, id);
CREATE INDEX IF NOT EXISTS account_deletion_requests_person
  ON account_deletion_requests(person_id, requested_at DESC);

INSERT INTO schema_migrations(version) VALUES ('027_account_deletion_requests') ON CONFLICT (version) DO NOTHING;
