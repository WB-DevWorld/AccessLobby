-- DIR-003: apps a person marked as favourites. It is the person's own record:
-- it grants nothing, and only that person can read it. Rows go when their
-- account deletion is completed. Additive only.
CREATE TABLE IF NOT EXISTS person_favourite_applications (
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, application_id)
);

INSERT INTO schema_migrations(version) VALUES ('065_favourite_applications') ON CONFLICT (version) DO NOTHING;
