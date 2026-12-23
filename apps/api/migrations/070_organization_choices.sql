-- ORG-001: which one organization, or none, a person lets a connected app see.
-- Each answer is a new version and the newest one counts, so the person's own
-- history stays true. An answer only narrows what GET /v1/my-organizations
-- returns to that app; it grants no entry, role or permission. Expand-only.
CREATE TABLE IF NOT EXISTS person_application_organization_choices (
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  client_id text NOT NULL CHECK (client_id ~ '^[a-z0-9_-]{1,80}$' AND client_id <> 'accesslobby-web'),
  version integer NOT NULL CHECK (version > 0),
  -- NULL means the person chose to share no organization.
  organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  chosen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, client_id, version)
);
CREATE INDEX IF NOT EXISTS person_application_organization_choices_organization_idx
  ON person_application_organization_choices (organization_id) WHERE organization_id IS NOT NULL;

CREATE OR REPLACE FUNCTION reject_organization_choice_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Organization choices are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS person_application_organization_choices_append_only ON person_application_organization_choices;
CREATE TRIGGER person_application_organization_choices_append_only BEFORE UPDATE OR DELETE ON person_application_organization_choices
  FOR EACH ROW EXECUTE FUNCTION reject_organization_choice_changes();
DROP TRIGGER IF EXISTS person_application_organization_choices_no_truncate ON person_application_organization_choices;
CREATE TRIGGER person_application_organization_choices_no_truncate BEFORE TRUNCATE ON person_application_organization_choices
  FOR EACH STATEMENT EXECUTE FUNCTION reject_organization_choice_changes();

INSERT INTO schema_migrations(version) VALUES ('070_organization_choices') ON CONFLICT (version) DO NOTHING;
