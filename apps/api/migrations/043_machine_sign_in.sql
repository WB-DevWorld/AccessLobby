-- 042 is reserved for permissions by purpose.
-- MID-002: how a registered service or AI agent signs in. Its owner registers
-- a public key; the private worker puts that key on a client of its own in the
-- sign-in service. The matching private key never reaches AccessLobby, and this
-- table holds nothing that can be used to sign in. Additive only.
CREATE TABLE IF NOT EXISTS machine_identity_sign_in (
  machine_identity_id uuid PRIMARY KEY REFERENCES machine_identities(id) ON DELETE RESTRICT,
  public_key jsonb NOT NULL,
  -- RFC 7638 thumbprint. Two identities may not share a key.
  key_id text NOT NULL UNIQUE CHECK (key_id ~ '^[A-Za-z0-9_-]{43}$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  submitted_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- waiting: the worker has still to set it up. closed: the client is switched off for good.
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'ready', 'failed', 'closed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error text CHECK (last_error IN ('sign_in_service_unavailable', 'sign_in_client_conflict')),
  -- Set once a client may exist in the sign-in service, so stopping knows to switch it off.
  client_may_exist boolean NOT NULL DEFAULT false,
  ready_at timestamptz,
  CHECK (status <> 'ready' OR ready_at IS NOT NULL),
  -- A private key member can never be stored, whatever the application code does.
  CHECK (NOT public_key ?| ARRAY['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'])
);
CREATE INDEX IF NOT EXISTS machine_identity_sign_in_work ON machine_identity_sign_in(next_attempt_at) WHERE status <> 'closed';

INSERT INTO schema_migrations(version) VALUES ('043_machine_sign_in') ON CONFLICT (version) DO NOTHING;
