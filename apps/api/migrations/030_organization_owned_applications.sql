-- ORG-APP-001 (audit EX03): an application can belong to an organization.
-- When owner_organization_id is set, the organization's active owners and
-- administrators manage the app, and the person who registered it
-- (owner_person_id, still the accountable requester for review and
-- activation) manages it only while they hold one of those roles. Apps
-- without an organization keep today's personal ownership. Additive only.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS owner_organization_id uuid
  REFERENCES organizations(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS applications_owner_organization_idx
  ON applications (owner_organization_id, created_at) WHERE owner_organization_id IS NOT NULL;

INSERT INTO schema_migrations(version) VALUES ('030_organization_owned_applications') ON CONFLICT (version) DO NOTHING;
