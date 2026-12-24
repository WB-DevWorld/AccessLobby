-- CNS-005 (rule 8 of PRV-001): a company says it deleted the work details of a
-- member whose organization stopped sharing or removed the app. Who that is, and
-- by when, is worked out from the answers and installations; only the company's
-- own statement needs a record. It is separate from 050, whose one statement per
-- permission still has to cover the member stopping later. Additive only.
CREATE TABLE IF NOT EXISTS organization_stop_deletions (
  person_id uuid NOT NULL,
  application_id uuid NOT NULL,
  purpose_code text NOT NULL,
  -- The member's permission.
  version integer NOT NULL,
  -- The organization's answer that ended.
  shared_organization_id uuid NOT NULL,
  organization_answer integer NOT NULL,
  -- The outside company.
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  confirmed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, application_id, purpose_code, version, organization_answer),
  FOREIGN KEY (person_id, application_id, purpose_code, version)
    REFERENCES sharing_decisions(person_id, application_id, purpose_code, version) ON DELETE RESTRICT,
  FOREIGN KEY (shared_organization_id, application_id, purpose_code, organization_answer)
    REFERENCES organization_sharing_decisions(organization_id, application_id, purpose_code, version) ON DELETE RESTRICT
);
DROP TRIGGER IF EXISTS organization_stop_deletions_append_only ON organization_stop_deletions;
CREATE TRIGGER organization_stop_deletions_append_only BEFORE UPDATE OR DELETE ON organization_stop_deletions
  FOR EACH ROW EXECUTE FUNCTION reject_sharing_record_changes();
DROP TRIGGER IF EXISTS organization_stop_deletions_no_truncate ON organization_stop_deletions;
CREATE TRIGGER organization_stop_deletions_no_truncate BEFORE TRUNCATE ON organization_stop_deletions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_sharing_record_changes();

INSERT INTO schema_migrations(version) VALUES ('073_organization_stop_deletions') ON CONFLICT (version) DO NOTHING;
