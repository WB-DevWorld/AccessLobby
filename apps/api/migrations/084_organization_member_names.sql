-- NAM-001: the name a person chose to show to one organization, and who in it
-- may see the member list. Expand-only: the previous release ignores both.
-- A name is only what that person typed. It is not checked, identifies nobody
-- and grants nothing; the person ID stays the identity.
CREATE TABLE IF NOT EXISTS organization_member_names (
  organization_id uuid NOT NULL,
  person_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, person_id),
  FOREIGN KEY (organization_id, person_id) REFERENCES organization_memberships(organization_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS organization_member_names_person ON organization_member_names (person_id);

-- Every way a membership can end removes the name with it.
CREATE OR REPLACE FUNCTION remove_organization_member_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM organization_member_names WHERE organization_id = NEW.organization_id AND person_id = NEW.person_id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS organization_member_name_ends ON organization_memberships;
CREATE TRIGGER organization_member_name_ends AFTER UPDATE OF status ON organization_memberships
  FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION remove_organization_member_name();

-- 'managers': ordinary members see the owners, the administrators and themselves.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS member_list_visibility text NOT NULL DEFAULT 'everyone'
  CHECK (member_list_visibility IN ('everyone', 'managers'));

INSERT INTO schema_migrations(version) VALUES ('084_organization_member_names') ON CONFLICT (version) DO NOTHING;
