-- NAM-002: the name on a person's own account, copied from the token they
-- signed in with, so that operators and the managers of an app the person uses
-- see who somebody is instead of an ID. The sign-in service stays its only
-- source: each signed-in visit writes it again, and removing it there removes
-- it here. A display label only: never an identity, never matched, never a
-- permission. Expand-only: the previous release ignores the table.
CREATE TABLE IF NOT EXISTS person_names (
  person_id uuid PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO schema_migrations(version) VALUES ('100_person_names') ON CONFLICT (version) DO NOTHING;
