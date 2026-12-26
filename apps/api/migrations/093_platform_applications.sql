-- PLT-001: a platform's own service may ask for the sign-in of an app, such as
-- one new shop. The right is part of what a reviewer approves with the service
-- and never changes afterwards; stopping the service ends it. Each app still
-- proves its own address and is still reviewed. Additive only.
CREATE TABLE IF NOT EXISTS machine_app_requesters (
  machine_identity_id uuid PRIMARY KEY REFERENCES machine_identities(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Which service asked for which app.
CREATE TABLE IF NOT EXISTS machine_app_registrations (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  machine_identity_id uuid NOT NULL REFERENCES machine_app_requesters(machine_identity_id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS machine_app_registrations_machine ON machine_app_registrations(machine_identity_id);

CREATE OR REPLACE FUNCTION guard_machine_app_requester() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM machine_identities m WHERE m.id = NEW.machine_identity_id AND m.status = 'requested'
      AND m.kind = 'service' AND m.owner_organization_id IS NOT NULL)
    THEN RAISE EXCEPTION 'Only a service of an organization that still waits for approval can ask for this'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS machine_app_requesters_guard ON machine_app_requesters;
CREATE TRIGGER machine_app_requesters_guard BEFORE INSERT ON machine_app_requesters
  FOR EACH ROW EXECUTE FUNCTION guard_machine_app_requester();

CREATE OR REPLACE FUNCTION reject_machine_app_registration_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Records of apps requested by services are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS machine_app_requesters_append_only ON machine_app_requesters;
CREATE TRIGGER machine_app_requesters_append_only BEFORE UPDATE OR DELETE ON machine_app_requesters
  FOR EACH ROW EXECUTE FUNCTION reject_machine_app_registration_changes();
DROP TRIGGER IF EXISTS machine_app_requesters_no_truncate ON machine_app_requesters;
CREATE TRIGGER machine_app_requesters_no_truncate BEFORE TRUNCATE ON machine_app_requesters
  FOR EACH STATEMENT EXECUTE FUNCTION reject_machine_app_registration_changes();
DROP TRIGGER IF EXISTS machine_app_registrations_append_only ON machine_app_registrations;
CREATE TRIGGER machine_app_registrations_append_only BEFORE UPDATE OR DELETE ON machine_app_registrations
  FOR EACH ROW EXECUTE FUNCTION reject_machine_app_registration_changes();
DROP TRIGGER IF EXISTS machine_app_registrations_no_truncate ON machine_app_registrations;
CREATE TRIGGER machine_app_registrations_no_truncate BEFORE TRUNCATE ON machine_app_registrations
  FOR EACH STATEMENT EXECUTE FUNCTION reject_machine_app_registration_changes();

INSERT INTO schema_migrations(version) VALUES ('093_platform_applications') ON CONFLICT (version) DO NOTHING;
