-- ROL-002: a high-risk operator action asked for by one operator and waiting
-- for a second. Additive only. action_key names the thing acted on, so one
-- thing has at most one waiting request; fingerprint is the exact change, so
-- the second operator can only approve what the first one asked for.
CREATE TABLE IF NOT EXISTS operator_action_requests (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('role_change', 'account_deletion')),
  action_key text NOT NULL CHECK (length(action_key) BETWEEN 1 AND 200),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  details jsonb NOT NULL,
  requested_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'declined', 'withdrawn', 'replaced', 'not_needed', 'expired')),
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  closed_at timestamptz,
  CHECK ((status = 'waiting') = (closed_at IS NULL)),
  -- The whole point of the table: nobody approves their own request.
  CHECK (status <> 'approved' OR (closed_by IS NOT NULL AND closed_by <> requested_by))
);
CREATE UNIQUE INDEX IF NOT EXISTS operator_action_requests_one_waiting ON operator_action_requests(action_key) WHERE status = 'waiting';

INSERT INTO schema_migrations(version) VALUES ('064_operator_action_requests') ON CONFLICT (version) DO NOTHING;
