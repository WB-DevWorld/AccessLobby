-- DIR-001: an app's description, and its owner's choice to list the app in the
-- public directory that people can read without signing in. No row means no
-- description and not listed. The choice alone never publishes an app: the
-- directory also requires an active, discoverable app that any signed-in
-- person may enter (src/application-directory.ts). Additive only.
CREATE TABLE IF NOT EXISTS application_directory_entries (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  description text CHECK (description IS NULL OR char_length(description) BETWEEN 10 AND 280),
  listed boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Null when the listing was turned off by the rule below, not by a person.
  changed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK (NOT listed OR description IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS application_directory_entries_listed_idx
  ON application_directory_entries(application_id) WHERE listed;

-- The choice belongs to the owner who made it, for the app as it was then. A
-- new owner, or a change to who may see or enter the app, turns it off until
-- the current owner chooses again. The description stays.
CREATE OR REPLACE FUNCTION unlist_changed_application() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE application_directory_entries SET listed = false, version = version + 1,
    changed_at = clock_timestamp(), changed_by = NULL
  WHERE application_id = NEW.id AND listed;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS applications_directory_unlist ON applications;
CREATE TRIGGER applications_directory_unlist AFTER UPDATE ON applications
  FOR EACH ROW WHEN (OLD.owner_organization_id IS DISTINCT FROM NEW.owner_organization_id
    OR OLD.owner_person_id IS DISTINCT FROM NEW.owner_person_id
    OR OLD.visibility IS DISTINCT FROM NEW.visibility
    OR OLD.admission IS DISTINCT FROM NEW.admission)
  EXECUTE FUNCTION unlist_changed_application();

INSERT INTO schema_migrations(version) VALUES ('033_application_directory') ON CONFLICT (version) DO NOTHING;
