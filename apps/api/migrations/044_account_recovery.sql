-- REC-001: a way back in for someone who can no longer use the email address
-- on their account. While signed in they save one recovery key. Later the key
-- opens a request; operators then follow docs/runbooks/account-recovery.md.
-- No email address is stored: contact_digest is a per-request hash of the new
-- address, removed when the request closes. Additive only.
CREATE TABLE IF NOT EXISTS account_recovery_keys (
  id uuid PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  lookup text NOT NULL UNIQUE CHECK (lookup ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
  key_hash text NOT NULL CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('active', 'replaced', 'removed', 'revoked', 'used')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  CHECK ((status = 'active') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS account_recovery_keys_one_active
  ON account_recovery_keys(person_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS account_recovery_requests (
  id uuid PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  key_id uuid NOT NULL REFERENCES account_recovery_keys(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('requested', 'waiting', 'approved', 'completed', 'cancelled', 'declined', 'expired')),
  contact_digest text CHECK (contact_digest ~ '^[a-f0-9]{64}$'),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  notified_at timestamptz,
  notified_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  wait_ends_at timestamptz,
  closed_at timestamptz,
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  reference text CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  CHECK (expires_at > requested_at),
  CHECK ((notified_at IS NULL) = (notified_by IS NULL) AND (notified_at IS NULL) = (wait_ends_at IS NULL)),
  CHECK (wait_ends_at IS NULL OR wait_ends_at > notified_at),
  CHECK (status NOT IN ('waiting', 'approved', 'completed') OR notified_at IS NOT NULL),
  CHECK ((status IN ('requested', 'waiting', 'approved')) = (closed_at IS NULL)),
  CHECK ((closed_at IS NULL) = (contact_digest IS NOT NULL)),
  CHECK (status NOT IN ('completed', 'declined') OR (closed_by IS NOT NULL AND reference IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS account_recovery_requests_one_open
  ON account_recovery_requests(person_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS account_recovery_requests_queue
  ON account_recovery_requests(requested_at, id);
CREATE INDEX IF NOT EXISTS account_recovery_requests_person
  ON account_recovery_requests(person_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS account_recovery_requests_key
  ON account_recovery_requests(key_id, requested_at DESC);

-- One row per approving operator: the key makes two approvals by one person
-- impossible. How many are needed is policy in src/account-recovery.ts.
CREATE TABLE IF NOT EXISTS account_recovery_approvals (
  request_id uuid NOT NULL REFERENCES account_recovery_requests(id) ON DELETE RESTRICT,
  approved_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (request_id, approved_by)
);

INSERT INTO schema_migrations(version) VALUES ('044_account_recovery') ON CONFLICT (version) DO NOTHING;
