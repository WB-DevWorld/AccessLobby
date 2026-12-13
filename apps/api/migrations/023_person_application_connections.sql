-- ADR 032: the apps a person has signed in to, so their account can list them
-- and disconnect one. A connection is the person's own record; it grants
-- nothing and is never consulted for authorization. Each app keeps its own
-- account and data. Disconnect ends that app's recorded sessions and sets
-- disconnected_at; a token issued after that clears it (the person used the
-- app again).
CREATE TABLE IF NOT EXISTS person_application_connections (
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  client_id text NOT NULL CHECK (client_id ~ '^[a-z0-9_-]{1,80}$'),
  first_connected_at timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (person_id, client_id)
);
CREATE INDEX IF NOT EXISTS person_application_connections_person_idx
  ON person_application_connections(person_id, last_signed_in_at DESC);

-- Start from the sessions apps have already recorded. The first-party web is
-- AccessLobby itself, not a connected app.
INSERT INTO person_application_connections(person_id, client_id, first_connected_at, last_signed_in_at)
SELECT person_id, client_id, min(created_at), max(created_at) FROM peer_session_receipts
WHERE expires_at > now() AND client_id <> 'accesslobby-web' AND client_id ~ '^[a-z0-9_-]{1,80}$'
GROUP BY person_id, client_id
ON CONFLICT (person_id, client_id) DO NOTHING;

-- Disconnecting is recorded in the person's own security history. It may end
-- no session, so its count can be zero. The two original CHECK constraints keep
-- their names and are only widened (the production migration rehearsal lists
-- them as reviewed widenings); a new constraint keeps session endings above zero.
ALTER TABLE account_security_events DROP CONSTRAINT IF EXISTS account_security_events_action_check;
ALTER TABLE account_security_events ADD CONSTRAINT account_security_events_action_check
  CHECK (action IN ('app_session_ended', 'app_disconnected'));
ALTER TABLE account_security_events DROP CONSTRAINT IF EXISTS account_security_events_receipt_count_check;
ALTER TABLE account_security_events ADD CONSTRAINT account_security_events_receipt_count_check CHECK (receipt_count >= 0);
ALTER TABLE account_security_events DROP CONSTRAINT IF EXISTS account_security_events_action_count_check;
ALTER TABLE account_security_events ADD CONSTRAINT account_security_events_action_count_check
  CHECK (action <> 'app_session_ended' OR receipt_count > 0);

INSERT INTO schema_migrations(version) VALUES ('023_person_application_connections') ON CONFLICT (version) DO NOTHING;
