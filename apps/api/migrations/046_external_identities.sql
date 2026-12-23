-- PID-001 (PRV-001 rule 1): private IDs for outside apps, one per company.
-- An ID space is a set of random IDs, at most one per person. Every outside
-- app starts in a space of its own. Apps share a space only while the
-- organization that owns them is a confirmed company. Nothing here opens sign-in to an outside app.
CREATE TABLE IF NOT EXISTS external_companies (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE RESTRICT,
  legal_name text NOT NULL CHECK (length(legal_name) BETWEEN 2 AND 200),
  confirmation_reference text NOT NULL CHECK (confirmation_reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS external_id_spaces (
  id uuid PRIMARY KEY,
  company_id uuid UNIQUE REFERENCES external_companies(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS external_space_applications (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  -- The owner the current IDs belong to. A different owner on the application means a sale.
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  space_id uuid NOT NULL REFERENCES external_id_spaces(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS external_space_applications_space_idx ON external_space_applications (space_id);
CREATE INDEX IF NOT EXISTS external_space_applications_organization_idx ON external_space_applications (organization_id);

CREATE TABLE IF NOT EXISTS external_subjects (
  space_id uuid NOT NULL REFERENCES external_id_spaces(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  subject text NOT NULL UNIQUE CHECK (subject ~ '^alx_[A-Za-z0-9_-]{43}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (space_id, person_id)
);
-- Which app was actually given a person's ID. A handover may only repeat an ID
-- the same app already holds, never one that belongs to a sister app.
CREATE TABLE IF NOT EXISTS external_subject_uses (
  application_id uuid NOT NULL REFERENCES external_space_applications(application_id) ON DELETE RESTRICT,
  space_id uuid NOT NULL,
  person_id uuid NOT NULL,
  first_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, space_id, person_id),
  FOREIGN KEY (space_id, person_id) REFERENCES external_subjects(space_id, person_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS external_space_moves (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES external_space_applications(application_id) ON DELETE RESTRICT,
  from_space_id uuid NOT NULL REFERENCES external_id_spaces(id) ON DELETE RESTRICT,
  to_space_id uuid NOT NULL REFERENCES external_id_spaces(id) ON DELETE RESTRICT,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  handover_until timestamptz NOT NULL,
  CHECK (from_space_id <> to_space_id),
  CHECK (handover_until >= moved_at)
);
CREATE INDEX IF NOT EXISTS external_space_moves_application_idx ON external_space_moves (application_id, moved_at DESC);

INSERT INTO schema_migrations(version) VALUES ('046_external_identities') ON CONFLICT (version) DO NOTHING;
