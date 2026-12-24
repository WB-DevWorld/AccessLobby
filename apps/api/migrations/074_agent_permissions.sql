-- MID-003, MID-004: what a service or AI agent may do beyond its owner's own
-- apps. An app's owner may let one organization's service or agent use the app
-- until an end date, and a person may let one AI agent act for them in one app.
-- Neither gives anybody a role or an entry to an app. Additive only.
CREATE TABLE IF NOT EXISTS machine_app_permissions (
  id uuid PRIMARY KEY,
  machine_identity_id uuid NOT NULL REFERENCES machine_identities(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  requested_access text NOT NULL CHECK (requested_access IN ('read', 'write')),
  requested_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'refused', 'ended')),
  -- What the app's owner allowed: never more than was asked for.
  access text CHECK (access IN ('read', 'write')),
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  expires_at timestamptz,
  -- Who owned the app when it said yes. The yes counts only while that owner still has the app.
  app_owner_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  app_owner_organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  ended_side text CHECK (ended_side IN ('requester', 'app', 'lapsed')),
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  ended_at timestamptz,
  CONSTRAINT machine_app_permissions_limit CHECK (access IS NULL OR access = 'read' OR requested_access = 'write'),
  CONSTRAINT machine_app_permissions_decision CHECK (num_nonnulls(decided_by, decided_at) IN (0, 2)
    AND (status NOT IN ('approved', 'refused') OR decided_by IS NOT NULL) AND (status <> 'requested' OR decided_by IS NULL)),
  CONSTRAINT machine_app_permissions_yes CHECK (num_nonnulls(access, expires_at) IN (0, 2)
    AND (access IS NULL) = (num_nonnulls(app_owner_person_id, app_owner_organization_id) = 0)
    AND num_nonnulls(app_owner_person_id, app_owner_organization_id) <= 1
    AND (status <> 'approved' OR access IS NOT NULL) AND (status NOT IN ('requested', 'refused') OR access IS NULL)
    AND (expires_at IS NULL OR (expires_at > decided_at AND expires_at <= decided_at + interval '366 days'))),
  CONSTRAINT machine_app_permissions_end CHECK ((status = 'ended') = (ended_at IS NOT NULL) AND (ended_side IS NULL) = (ended_at IS NULL)
    AND (ended_by IS NULL) = (ended_side IS NULL OR ended_side = 'lapsed'))
);
-- One open question or yes at a time for the same service and app.
CREATE UNIQUE INDEX IF NOT EXISTS machine_app_permissions_open ON machine_app_permissions(machine_identity_id, application_id)
  WHERE status IN ('requested', 'approved');
CREATE INDEX IF NOT EXISTS machine_app_permissions_application ON machine_app_permissions(application_id, status);

CREATE TABLE IF NOT EXISTS person_agent_permissions (
  id uuid PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  machine_identity_id uuid NOT NULL REFERENCES machine_identities(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  access text NOT NULL CHECK (access IN ('read', 'write')),
  allowed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text CHECK (end_reason IN ('stopped', 'replaced', 'disconnected', 'lapsed')),
  CONSTRAINT person_agent_permissions_end_date CHECK (expires_at > allowed_at AND expires_at <= allowed_at + interval '91 days'),
  CONSTRAINT person_agent_permissions_end CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS person_agent_permissions_open ON person_agent_permissions(person_id, machine_identity_id, application_id)
  WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS person_agent_permissions_person ON person_agent_permissions(person_id, allowed_at);

-- A pass works in one app only, for at most five minutes. Only its hash is kept.
CREATE TABLE IF NOT EXISTS machine_passes (
  pass_hash text PRIMARY KEY CHECK (pass_hash ~ '^[0-9a-f]{64}$'),
  machine_identity_id uuid NOT NULL REFERENCES machine_identities(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  person_permission_id uuid REFERENCES person_agent_permissions(id) ON DELETE RESTRICT,
  -- When the sign-in token was issued: a key replaced later ends the pass too.
  token_issued_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT machine_passes_short CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')
);
CREATE INDEX IF NOT EXISTS machine_passes_expiry ON machine_passes(expires_at);

-- An answer is a record: what was asked and allowed cannot change, and an end is final.
CREATE OR REPLACE FUNCTION guard_machine_app_permission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'App permissions of services are never deleted'; END IF;
  IF (NEW.id, NEW.machine_identity_id, NEW.application_id, NEW.requested_access, NEW.requested_by, NEW.requested_at)
    IS DISTINCT FROM (OLD.id, OLD.machine_identity_id, OLD.application_id, OLD.requested_access, OLD.requested_by, OLD.requested_at)
    THEN RAISE EXCEPTION 'What a service asked for cannot change'; END IF;
  IF OLD.status IN ('refused', 'ended') OR (OLD.status = 'approved' AND NEW.status NOT IN ('approved', 'ended'))
    THEN RAISE EXCEPTION 'An app permission cannot go back to an earlier state'; END IF;
  IF OLD.status <> 'requested' AND (NEW.access, NEW.decided_by, NEW.decided_at, NEW.expires_at, NEW.app_owner_person_id, NEW.app_owner_organization_id)
    IS DISTINCT FROM (OLD.access, OLD.decided_by, OLD.decided_at, OLD.expires_at, OLD.app_owner_person_id, OLD.app_owner_organization_id)
    THEN RAISE EXCEPTION 'A recorded answer cannot change'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS machine_app_permissions_guard ON machine_app_permissions;
CREATE TRIGGER machine_app_permissions_guard BEFORE UPDATE OR DELETE ON machine_app_permissions
  FOR EACH ROW EXECUTE FUNCTION guard_machine_app_permission();
DROP TRIGGER IF EXISTS machine_app_permissions_no_truncate ON machine_app_permissions;
CREATE TRIGGER machine_app_permissions_no_truncate BEFORE TRUNCATE ON machine_app_permissions
  FOR EACH STATEMENT EXECUTE FUNCTION guard_machine_app_permission();

CREATE OR REPLACE FUNCTION guard_person_agent_permission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Agent permissions are never deleted'; END IF;
  IF (NEW.id, NEW.person_id, NEW.machine_identity_id, NEW.application_id, NEW.access, NEW.allowed_at, NEW.expires_at)
    IS DISTINCT FROM (OLD.id, OLD.person_id, OLD.machine_identity_id, OLD.application_id, OLD.access, OLD.allowed_at, OLD.expires_at)
    OR OLD.ended_at IS NOT NULL THEN RAISE EXCEPTION 'An agent permission can only be ended, once'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS person_agent_permissions_guard ON person_agent_permissions;
CREATE TRIGGER person_agent_permissions_guard BEFORE UPDATE OR DELETE ON person_agent_permissions
  FOR EACH ROW EXECUTE FUNCTION guard_person_agent_permission();
DROP TRIGGER IF EXISTS person_agent_permissions_no_truncate ON person_agent_permissions;
CREATE TRIGGER person_agent_permissions_no_truncate BEFORE TRUNCATE ON person_agent_permissions
  FOR EACH STATEMENT EXECUTE FUNCTION guard_person_agent_permission();

INSERT INTO schema_migrations(version) VALUES ('074_agent_permissions') ON CONFLICT (version) DO NOTHING;
