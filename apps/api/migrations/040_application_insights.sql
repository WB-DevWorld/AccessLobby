-- INS-001: private totals for the people who manage an app. The totals are
-- counted from the connections AccessLobby already records (023); nothing new
-- is collected about anyone. Additive index only, for counting by app.
CREATE INDEX IF NOT EXISTS person_application_connections_client_idx
  ON person_application_connections(client_id, last_signed_in_at DESC);

INSERT INTO schema_migrations(version) VALUES ('040_application_insights') ON CONFLICT (version) DO NOTHING;
