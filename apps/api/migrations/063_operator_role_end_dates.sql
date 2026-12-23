-- ROL-001: an operator role can end by itself. Additive only: no existing
-- grant gets an end date. The platform owner role can never have one, so time
-- alone can never leave AccessLobby without an owner.
ALTER TABLE platform_operator_roles ADD COLUMN IF NOT EXISTS expires_at timestamptz
  CONSTRAINT platform_operator_roles_owner_has_no_end CHECK (expires_at IS NULL OR role <> 'platform_owner');

INSERT INTO schema_migrations(version) VALUES ('063_operator_role_end_dates') ON CONFLICT (version) DO NOTHING;
