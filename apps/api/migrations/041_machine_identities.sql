-- MID-001: a record of the services and AI agents that act for a person or an
-- organization. Each has one owner, one responsible person, the apps it may
-- use and an end date, and works only after an operator approves it. A machine
-- identity is never a person. This records no key, secret or token, and by
-- itself lets nothing sign in. Additive only.
CREATE TABLE IF NOT EXISTS machine_identities (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('service', 'ai_agent')),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 10 AND 500),
  owner_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  owner_organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  responsible_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'stopped')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_reference text CHECK (decision_reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  stopped_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  stopped_at timestamptz,
  CONSTRAINT machine_identities_one_owner CHECK (num_nonnulls(owner_person_id, owner_organization_id) = 1),
  CONSTRAINT machine_identities_personal_responsible CHECK (owner_person_id IS NULL OR responsible_person_id = owner_person_id),
  CONSTRAINT machine_identities_end_date CHECK (expires_at > created_at AND expires_at <= created_at + interval '366 days'),
  CONSTRAINT machine_identities_decision CHECK (num_nonnulls(decided_by, decided_at, decision_reference) IN (0, 3)
    AND (status NOT IN ('approved', 'rejected') OR decided_by IS NOT NULL) AND (status <> 'requested' OR decided_by IS NULL)
    AND (decided_by IS NULL OR decided_by <> created_by)),
  CONSTRAINT machine_identities_stop CHECK (num_nonnulls(stopped_by, stopped_at) IN (0, 2) AND ((status = 'stopped') = (stopped_by IS NOT NULL)))
);
CREATE UNIQUE INDEX IF NOT EXISTS machine_identities_person_name ON machine_identities(owner_person_id, lower(name))
  WHERE owner_person_id IS NOT NULL AND status IN ('requested', 'approved');
CREATE UNIQUE INDEX IF NOT EXISTS machine_identities_organization_name ON machine_identities(owner_organization_id, lower(name))
  WHERE owner_organization_id IS NOT NULL AND status IN ('requested', 'approved');
CREATE INDEX IF NOT EXISTS machine_identities_queue ON machine_identities(status, id);

-- The apps it may use, and whether it may only read or also change things.
CREATE TABLE IF NOT EXISTS machine_identity_applications (
  machine_identity_id uuid NOT NULL REFERENCES machine_identities(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  access text NOT NULL CHECK (access IN ('read', 'write')),
  PRIMARY KEY (machine_identity_id, application_id)
);
CREATE INDEX IF NOT EXISTS machine_identity_applications_application ON machine_identity_applications(application_id);

-- One event for each version, so history has no gap.
CREATE TABLE IF NOT EXISTS machine_identity_events (
  machine_identity_id uuid NOT NULL REFERENCES machine_identities(id) ON DELETE RESTRICT,
  actor_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('created', 'approved', 'rejected', 'responsibility_taken', 'key_set', 'stopped', 'stopped_by_operator')),
  version integer NOT NULL CHECK (version >= 1),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (machine_identity_id, version)
);

-- What an operator approved cannot be edited afterwards, and stopping or
-- rejecting is final: a changed service or agent is registered again.
CREATE OR REPLACE FUNCTION guard_machine_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Machine identities are never deleted'; END IF;
  IF (NEW.id, NEW.kind, NEW.name, NEW.purpose, NEW.owner_person_id, NEW.owner_organization_id, NEW.created_by, NEW.created_at, NEW.expires_at)
    IS DISTINCT FROM (OLD.id, OLD.kind, OLD.name, OLD.purpose, OLD.owner_person_id, OLD.owner_organization_id, OLD.created_by, OLD.created_at, OLD.expires_at)
    THEN RAISE EXCEPTION 'What a machine identity was registered with cannot change'; END IF;
  IF OLD.status IN ('rejected', 'stopped') OR (OLD.status = 'approved' AND NEW.status NOT IN ('approved', 'stopped'))
    THEN RAISE EXCEPTION 'A machine identity cannot go back to an earlier state'; END IF;
  IF OLD.decided_by IS NOT NULL AND (NEW.decided_by, NEW.decided_at, NEW.decision_reference)
    IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_reference)
    THEN RAISE EXCEPTION 'A recorded decision cannot change'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS machine_identities_guard ON machine_identities;
CREATE TRIGGER machine_identities_guard BEFORE UPDATE OR DELETE ON machine_identities
  FOR EACH ROW EXECUTE FUNCTION guard_machine_identity();
DROP TRIGGER IF EXISTS machine_identities_no_truncate ON machine_identities;
CREATE TRIGGER machine_identities_no_truncate BEFORE TRUNCATE ON machine_identities
  FOR EACH STATEMENT EXECUTE FUNCTION guard_machine_identity();

CREATE OR REPLACE FUNCTION reject_machine_identity_record_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Machine identity records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS machine_identity_applications_append_only ON machine_identity_applications;
CREATE TRIGGER machine_identity_applications_append_only BEFORE UPDATE OR DELETE ON machine_identity_applications
  FOR EACH ROW EXECUTE FUNCTION reject_machine_identity_record_changes();
DROP TRIGGER IF EXISTS machine_identity_applications_no_truncate ON machine_identity_applications;
CREATE TRIGGER machine_identity_applications_no_truncate BEFORE TRUNCATE ON machine_identity_applications
  FOR EACH STATEMENT EXECUTE FUNCTION reject_machine_identity_record_changes();
DROP TRIGGER IF EXISTS machine_identity_events_append_only ON machine_identity_events;
CREATE TRIGGER machine_identity_events_append_only BEFORE UPDATE OR DELETE ON machine_identity_events
  FOR EACH ROW EXECUTE FUNCTION reject_machine_identity_record_changes();
DROP TRIGGER IF EXISTS machine_identity_events_no_truncate ON machine_identity_events;
CREATE TRIGGER machine_identity_events_no_truncate BEFORE TRUNCATE ON machine_identity_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_machine_identity_record_changes();

INSERT INTO schema_migrations(version) VALUES ('041_machine_identities') ON CONFLICT (version) DO NOTHING;
