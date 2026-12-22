-- DEV-003. Keys an app proves itself with, managed by the people who manage the
-- app. Only the public half is ever sent here, so this table holds nothing that
-- can be used to sign in. The private worker copies it to the sign-in service.
CREATE TABLE IF NOT EXISTS application_keys (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  public_key jsonb NOT NULL,
  -- RFC 7638 thumbprint. Unique for ever: a removed key may have leaked, so it cannot come back.
  key_id text NOT NULL UNIQUE CHECK (key_id ~ '^[A-Za-z0-9_-]{43}$'),
  added_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  removed_at timestamptz,
  CHECK ((removed_by IS NULL) = (removed_at IS NULL)),
  -- A private key member can never be stored, whatever the application code does.
  CHECK (NOT public_key ?| ARRAY['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'])
);
CREATE INDEX IF NOT EXISTS application_keys_current ON application_keys(application_id) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS application_key_settings (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  required boolean NOT NULL DEFAULT false,
  -- Each change is a new revision. applied_revision is what the sign-in service was last confirmed to have.
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  applied_revision integer NOT NULL DEFAULT 0 CHECK (applied_revision >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error text CHECK (last_error IN ('sign_in_service_unavailable', 'sign_in_settings_differ', 'administrator_secret_in_use')),
  CHECK (applied_revision <= revision)
);
CREATE INDEX IF NOT EXISTS application_key_settings_work ON application_key_settings(next_attempt_at) WHERE applied_revision < revision;

INSERT INTO schema_migrations(version) VALUES ('058_application_keys') ON CONFLICT (version) DO NOTHING;
