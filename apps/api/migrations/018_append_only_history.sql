-- Operator, application and organization history is append-only, like review,
-- lifecycle and launch commands (010/012/016). Reruns replace the same function
-- and triggers and keep existing indexes. No API path updates or deletes these
-- rows, and no retention cleanup removes them. The FOR SHARE row lock used by
-- authentication invalidation fires no UPDATE trigger.
CREATE OR REPLACE FUNCTION reject_history_event_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'History event records are append-only (%)', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS operator_audit_events_append_only ON operator_audit_events;
CREATE TRIGGER operator_audit_events_append_only BEFORE UPDATE OR DELETE ON operator_audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_history_event_changes();
DROP TRIGGER IF EXISTS application_events_append_only ON application_events;
CREATE TRIGGER application_events_append_only BEFORE UPDATE OR DELETE ON application_events
  FOR EACH ROW EXECUTE FUNCTION reject_history_event_changes();
DROP TRIGGER IF EXISTS organization_events_append_only ON organization_events;
CREATE TRIGGER organization_events_append_only BEFORE UPDATE OR DELETE ON organization_events
  FOR EACH ROW EXECUTE FUNCTION reject_history_event_changes();

-- Row triggers do not fire for TRUNCATE. Refuse it at statement level too.
DROP TRIGGER IF EXISTS operator_audit_events_no_truncate ON operator_audit_events;
CREATE TRIGGER operator_audit_events_no_truncate BEFORE TRUNCATE ON operator_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_event_changes();
DROP TRIGGER IF EXISTS application_events_no_truncate ON application_events;
CREATE TRIGGER application_events_no_truncate BEFORE TRUNCATE ON application_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_event_changes();
DROP TRIGGER IF EXISTS organization_events_no_truncate ON organization_events;
CREATE TRIGGER organization_events_no_truncate BEFORE TRUNCATE ON organization_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_event_changes();

-- Bounded history reads filter by actor or target and page by descending id.
-- Plain CREATE INDEX: the migration batch is one transaction, so CONCURRENTLY
-- is unavailable. Each build briefly blocks writes to its table.
CREATE INDEX IF NOT EXISTS operator_audit_events_actor_idx ON operator_audit_events(actor_person_id, id DESC);
CREATE INDEX IF NOT EXISTS operator_audit_events_target_idx ON operator_audit_events(lower(target_id), id DESC);
CREATE INDEX IF NOT EXISTS operator_audit_events_action_reference_idx ON operator_audit_events(action, reference);
CREATE INDEX IF NOT EXISTS organization_events_organization_idx ON organization_events(organization_id, id DESC);
CREATE INDEX IF NOT EXISTS application_events_application_idx ON application_events(application_id, id DESC);

INSERT INTO schema_migrations(version) VALUES ('018_append_only_history') ON CONFLICT (version) DO NOTHING;
