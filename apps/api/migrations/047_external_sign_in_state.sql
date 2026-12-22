-- EXT-001: short-lived state of the sign-in service for outside apps: codes,
-- access tokens, browser sessions and unfinished sign-ins. Rows are found only
-- by the hash of their identifier, so a copy of this table holds no usable
-- code, token or session. Every row expires. Nothing here activates an app.
CREATE TABLE IF NOT EXISTS external_sign_in_state (
  model text NOT NULL CHECK (model ~ '^[A-Za-z]{2,60}$'),
  id_hash text NOT NULL CHECK (id_hash ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL,
  grant_hash text CHECK (grant_hash ~ '^[a-f0-9]{64}$'),
  uid_hash text CHECK (uid_hash ~ '^[a-f0-9]{64}$'),
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (model, id_hash)
);
CREATE INDEX IF NOT EXISTS external_sign_in_state_grant_idx ON external_sign_in_state (grant_hash) WHERE grant_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS external_sign_in_state_uid_idx ON external_sign_in_state (model, uid_hash) WHERE uid_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS external_sign_in_state_expiry_idx ON external_sign_in_state (expires_at);

CREATE INDEX IF NOT EXISTS external_sign_in_state_person_idx ON external_sign_in_state ((payload->>'accountId')) WHERE model='Session';

-- Sign-ins to end in outside apps: one app (the person stopped sharing) or one
-- browser (AccessLobby itself signed out). Access has already stopped; this is
-- the notice to the company. A row goes once every app has answered.
CREATE TABLE IF NOT EXISTS external_session_endings (
  id uuid PRIMARY KEY,
  person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  application_id uuid REFERENCES applications(id) ON DELETE RESTRICT,
  session_hash text CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((person_id IS NOT NULL AND application_id IS NOT NULL) <> (session_hash IS NOT NULL)),
  CHECK ((person_id IS NULL) = (application_id IS NULL))
);
CREATE INDEX IF NOT EXISTS external_session_endings_person_idx ON external_session_endings (person_id, application_id);

INSERT INTO schema_migrations(version) VALUES ('047_external_sign_in_state') ON CONFLICT (version) DO NOTHING;
