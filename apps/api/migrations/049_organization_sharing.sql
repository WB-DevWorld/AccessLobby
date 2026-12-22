-- CNS-004 (rule 3 of PRV-001): work details need two approvals. An owner or
-- administrator of the organization allows the app, on top of the confirmed
-- installation (036); then the person picks the one organization to share.
-- Two checks of 042 are replaced by wider ones: every row the earlier rule
-- accepted, and every row the previous release writes, still passes.
ALTER TABLE sharing_requests ADD COLUMN IF NOT EXISTS work_need text NOT NULL DEFAULT 'none' CHECK (work_need IN ('none', 'optional', 'needed'));
ALTER TABLE sharing_requests DROP CONSTRAINT IF EXISTS sharing_requests_needed_reason;
ALTER TABLE sharing_requests ADD CONSTRAINT sharing_requests_needed_reason
  CHECK (('needed' IN (name_need, email_need, work_need)) = (needed_reason IS NOT NULL));

ALTER TABLE sharing_decisions ADD COLUMN IF NOT EXISTS share_organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT;
ALTER TABLE sharing_decisions DROP CONSTRAINT IF EXISTS sharing_decisions_items;
ALTER TABLE sharing_decisions ADD CONSTRAINT sharing_decisions_items
  CHECK (choice = 'allowed' OR NOT (share_name OR share_email OR share_organization_id IS NOT NULL));
ALTER TABLE sharing_decisions DROP CONSTRAINT IF EXISTS sharing_decisions_ask_again;
ALTER TABLE sharing_decisions ADD CONSTRAINT sharing_decisions_ask_again
  CHECK ((ask_again_at IS NOT NULL) = (share_name OR share_email OR share_organization_id IS NOT NULL) AND (ask_again_at IS NULL OR ask_again_at > decided_at));

-- Every answer of an organization, with the exact words shown. The newest one counts.
CREATE TABLE IF NOT EXISTS organization_sharing_decisions (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL,
  purpose_code text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  request_id uuid NOT NULL,
  installation_id uuid NOT NULL REFERENCES organization_installations(id) ON DELETE RESTRICT,
  choice text NOT NULL CHECK (choice IN ('allowed', 'refused', 'withdrawn')),
  wording text NOT NULL CHECK (length(wording) BETWEEN 1 AND 6000),
  decided_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, application_id, purpose_code, version),
  FOREIGN KEY (request_id, application_id, purpose_code) REFERENCES sharing_requests(id, application_id, purpose_code) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS organization_sharing_decisions_request ON organization_sharing_decisions(request_id);
CREATE INDEX IF NOT EXISTS sharing_decisions_organization ON sharing_decisions(share_organization_id) WHERE share_organization_id IS NOT NULL;
DROP TRIGGER IF EXISTS organization_sharing_decisions_append_only ON organization_sharing_decisions;
CREATE TRIGGER organization_sharing_decisions_append_only BEFORE UPDATE OR DELETE ON organization_sharing_decisions
  FOR EACH ROW EXECUTE FUNCTION reject_sharing_record_changes();
DROP TRIGGER IF EXISTS organization_sharing_decisions_no_truncate ON organization_sharing_decisions;
CREATE TRIGGER organization_sharing_decisions_no_truncate BEFORE TRUNCATE ON organization_sharing_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_sharing_record_changes();

INSERT INTO schema_migrations(version) VALUES ('049_organization_sharing') ON CONFLICT (version) DO NOTHING;
