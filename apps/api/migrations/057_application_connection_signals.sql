-- DEV-002. When each app last used each part of the connection, for the people
-- who manage it. One row per app and signal, no person and no history. Times
-- are written at most about once a minute.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signals_recorded_since timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS application_connection_signals (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  signal text NOT NULL CHECK (signal IN ('identity', 'entry', 'receipt', 'session_check', 'sign_out')),
  last_accepted_at timestamptz,
  last_refused_at timestamptz,
  last_refused_code text CHECK (last_refused_code ~ '^[a-z_]{3,64}$'),
  PRIMARY KEY (application_id, signal),
  CHECK ((last_refused_at IS NULL) = (last_refused_code IS NULL)),
  CHECK (last_accepted_at IS NOT NULL OR last_refused_at IS NOT NULL)
);
INSERT INTO schema_migrations(version) VALUES ('057_application_connection_signals') ON CONFLICT (version) DO NOTHING;
