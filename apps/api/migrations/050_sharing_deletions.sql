-- CNS-003 (rule 8 of PRV-001): a company says it deleted what AccessLobby
-- supplied about a person who stopped sharing. Who stopped, and by when the
-- company must delete, is worked out from sharing_decisions; only the
-- company's own statement needs a record. Additive only.
CREATE TABLE IF NOT EXISTS sharing_deletions (
  person_id uuid NOT NULL,
  application_id uuid NOT NULL,
  purpose_code text NOT NULL,
  -- The permission that ended.
  version integer NOT NULL,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  confirmed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, application_id, purpose_code, version),
  FOREIGN KEY (person_id, application_id, purpose_code, version)
    REFERENCES sharing_decisions(person_id, application_id, purpose_code, version) ON DELETE RESTRICT
);
DROP TRIGGER IF EXISTS sharing_deletions_append_only ON sharing_deletions;
CREATE TRIGGER sharing_deletions_append_only BEFORE UPDATE OR DELETE ON sharing_deletions
  FOR EACH ROW EXECUTE FUNCTION reject_sharing_record_changes();
DROP TRIGGER IF EXISTS sharing_deletions_no_truncate ON sharing_deletions;
CREATE TRIGGER sharing_deletions_no_truncate BEFORE TRUNCATE ON sharing_deletions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_sharing_record_changes();

INSERT INTO schema_migrations(version) VALUES ('050_sharing_deletions') ON CONFLICT (version) DO NOTHING;
