-- ADR 031: named platform governance roles and the operator-recorded sign-up
-- setting. Additive only: existing grants, audit rows and roles are unchanged.
ALTER TABLE platform_operator_roles DROP CONSTRAINT IF EXISTS platform_operator_roles_role_check;
ALTER TABLE platform_operator_roles ADD CONSTRAINT platform_operator_roles_role_check
  CHECK (role IN ('support_reader', 'application_reviewer', 'identity_operator', 'application_operator',
    'platform_admin', 'platform_owner'));

-- One row at most. No row means no operator has recorded a choice and the
-- deployment default (PUBLIC_REGISTRATION_ENABLED applied by iam-config) governs.
-- applied_version records which saved version the protected apply step last
-- wrote to the IAM realm and read back.
CREATE TABLE IF NOT EXISTS platform_registration_setting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL,
  version bigint NOT NULL CHECK (version >= 1),
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  changed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now(),
  applied_version bigint CHECK (applied_version >= 1 AND applied_version <= version),
  applied_enabled boolean,
  applied_at timestamptz,
  CHECK ((applied_version IS NULL) = (applied_at IS NULL) AND (applied_version IS NULL) = (applied_enabled IS NULL))
);

INSERT INTO schema_migrations(version) VALUES ('021_platform_roles_and_registration') ON CONFLICT (version) DO NOTHING;
