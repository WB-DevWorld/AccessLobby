-- ENT-001: a person whom a restricted app did not let in may ask its managers.
-- One row for each person and app: the newest question only. The answer "yes"
-- is the ordinary entry grant, so this table never lets anybody in. The name
-- is what the person typed; it goes when a manager says no. Additive only.
CREATE TABLE IF NOT EXISTS application_entry_requests (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  name text CHECK (char_length(name) BETWEEN 2 AND 80),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  declined_at timestamptz,
  PRIMARY KEY (application_id, person_id),
  CHECK ((declined_at IS NULL) = (name IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS application_entry_requests_person ON application_entry_requests(person_id);

INSERT INTO schema_migrations(version) VALUES ('094_application_entry_requests') ON CONFLICT (version) DO NOTHING;
