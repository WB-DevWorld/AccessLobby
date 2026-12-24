-- DIR-004: an organization's description, and its owner's choice to be found in
-- the public directory. No row means no description and not listed. The public
-- id names the organization's page, so the internal organization ID is never
-- published. An operator can take a listing down and keep it down. Additive only.
CREATE TABLE IF NOT EXISTS organization_directory_entries (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  description text CHECK (description IS NULL OR char_length(description) BETWEEN 10 AND 280),
  listed boolean NOT NULL DEFAULT false,
  blocked boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK (NOT listed OR description IS NOT NULL),
  CHECK (NOT (listed AND blocked))
);
CREATE INDEX IF NOT EXISTS organization_directory_entries_listed_idx
  ON organization_directory_entries(organization_id) WHERE listed;

INSERT INTO schema_migrations(version) VALUES ('056_organization_directory') ON CONFLICT (version) DO NOTHING;
