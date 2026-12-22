-- ORG-002: who AccessLobby's operators reach at an organization about billing,
-- technical or security matters. Expand-only: the previous release ignores it.
-- The address is what an owner or administrator typed. It is not confirmed,
-- grants nothing and never identifies a person.
CREATE TABLE IF NOT EXISTS organization_contacts (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('billing', 'technical', 'security')),
  name text CHECK (char_length(name) BETWEEN 2 AND 80),
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  updated_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, kind)
);

INSERT INTO schema_migrations(version) VALUES ('055_organization_contacts') ON CONFLICT (version) DO NOTHING;
