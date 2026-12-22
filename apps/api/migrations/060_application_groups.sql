-- DEV-006. Several clients of one app (website, phone, test) shown together to the
-- people who manage them. A label only: it changes nobody's access. The owner
-- columns mirror applications, and a member counts only while both owners match.
CREATE TABLE IF NOT EXISTS application_groups (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120 AND name !~ '[[:cntrl:]]'),
  owner_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  owner_organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS application_groups_person_idx ON application_groups(owner_person_id) WHERE owner_organization_id IS NULL;
CREATE INDEX IF NOT EXISTS application_groups_organization_idx ON application_groups(owner_organization_id) WHERE owner_organization_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS application_group_members (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL REFERENCES application_groups(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('live','test')),
  updated_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS application_group_members_group_idx ON application_group_members(group_id);
INSERT INTO schema_migrations(version) VALUES ('060_application_groups') ON CONFLICT (version) DO NOTHING;
