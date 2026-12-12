-- Organisation type (ADR 023): one shared, self-described structural kind per
-- organization, plus a separate optional free-text business category. Peer
-- roles such as supplier, seller, logistics, warehouse or agency are not
-- types. A type never changes membership, admission or operator authority.
-- Only a future verification process may set pending, verified or rejected;
-- first-party routes set self_described only. Existing rows keep a NULL type.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS organization_type text;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS business_category text;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS type_status text NOT NULL DEFAULT 'self_described';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS type_declared_by uuid REFERENCES persons(id) ON DELETE RESTRICT;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS type_declared_at timestamptz;

-- Named constraints are replaced on every run so the reviewed definitions stay current.
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_organization_type_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_organization_type_check CHECK (organization_type IN (
  'business', 'sole_proprietor', 'nonprofit', 'educational_institution', 'association', 'cooperative',
  'community_organization', 'government_institution', 'project_organization', 'informal_group'));
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_type_status_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_type_status_check
  CHECK (type_status IN ('self_described', 'pending', 'verified', 'rejected'));
-- No status other than self_described can exist without a declared type.
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_type_status_requires_type_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_type_status_requires_type_check
  CHECK (organization_type IS NOT NULL OR type_status = 'self_described');
-- A declared type always records who declared it and when; a cleared type records neither.
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_type_declaration_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_type_declaration_check CHECK (
  (organization_type IS NULL AND type_declared_by IS NULL AND type_declared_at IS NULL) OR
  (organization_type IS NOT NULL AND type_declared_by IS NOT NULL AND type_declared_at IS NOT NULL));
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_business_category_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_business_category_check CHECK (
  char_length(business_category) BETWEEN 2 AND 80 AND business_category = btrim(business_category) AND
  business_category !~ '[\x01-\x1f\x7f-\x9f]');

INSERT INTO schema_migrations(version) VALUES ('019_organisation_types') ON CONFLICT (version) DO NOTHING;
