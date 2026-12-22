-- SCIM-001: a large company's own staff directory adds and removes the
-- company's people in its AccessLobby organization (SCIM 2.0). Off for every
-- organization until an AccessLobby operator turns it on. Expand-only.
--
-- `domains` are the company's own email domains, checked by the operator who
-- turned the import on. Only addresses in them can be invited by the import.
CREATE TABLE IF NOT EXISTS staff_import_settings (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('on', 'off')),
  domains text[] NOT NULL CHECK (cardinality(domains) BETWEEN 1 AND 20),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  changed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reference text NOT NULL CHECK (length(reference) BETWEEN 4 AND 120)
);

-- The secret keys an owner gives the company's directory. Only a SHA-256 of a
-- 256-bit random key is stored. A key can only end; it is never reopened.
CREATE TABLE IF NOT EXISTS staff_import_keys (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES staff_import_settings(organization_id) ON DELETE RESTRICT,
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX IF NOT EXISTS staff_import_keys_organization_idx ON staff_import_keys (organization_id, created_at DESC);

-- What the company's directory last said about each person. It is not an
-- account and not a membership: the person joins only by accepting the
-- invitation, and `invitation_id` is the only link to who accepted. Names,
-- phone numbers and other details the directory sends are never stored. Rows
-- are deleted when the directory deletes the person, and otherwise 30 days
-- after the person was stopped or the import was turned off.
CREATE TABLE IF NOT EXISTS staff_import_people (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES staff_import_settings(organization_id) ON DELETE RESTRICT,
  user_name text NOT NULL CHECK (length(user_name) BETWEEN 1 AND 254),
  external_id text CHECK (length(external_id) BETWEEN 1 AND 255),
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  active boolean NOT NULL,
  invitation_id uuid REFERENCES organization_email_invitations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  stopped_at timestamptz,
  CHECK (active = (stopped_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_import_people_user_name ON staff_import_people (organization_id, lower(user_name));
CREATE INDEX IF NOT EXISTS staff_import_people_order ON staff_import_people (organization_id, created_at, id);
CREATE INDEX IF NOT EXISTS staff_import_people_external ON staff_import_people (organization_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS staff_import_people_email ON staff_import_people (organization_id, email);
CREATE INDEX IF NOT EXISTS staff_import_people_invitation ON staff_import_people (invitation_id) WHERE invitation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS staff_import_people_stopped ON staff_import_people (stopped_at) WHERE stopped_at IS NOT NULL;

INSERT INTO schema_migrations(version) VALUES ('068_staff_import') ON CONFLICT (version) DO NOTHING;
