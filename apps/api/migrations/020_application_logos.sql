-- Reviewed branding shown on sign-in pages (ADR 030). Separate from OIDC
-- configuration and approval, like launch links. A removed logo keeps its row.
CREATE TABLE IF NOT EXISTS application_logos (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  png bytea CHECK (png IS NULL OR octet_length(png) BETWEEN 57 AND 262144),
  revision bigint NOT NULL CHECK (revision >= 1),
  updated_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$')
);

INSERT INTO schema_migrations(version) VALUES ('020_application_logos') ON CONFLICT (version) DO NOTHING;
