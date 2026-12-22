-- EVT-001 (audit EX07): every change to who may act is recorded as an
-- ordered event in the same transaction as the change itself, so a committed
-- change always has its event and a rolled-back change never does. Triggers
-- on the authority tables write the events, which covers every writer,
-- including the previous API release. Expand-only: new tables, functions and
-- triggers; nothing earlier is altered.
--
-- A stream is one scope: an organization (memberships, roles, its status),
-- an application (entry grants, status, owner) or a person (account status,
-- ended sessions). Each stream has a gapless revision: the stream row is
-- locked and advanced by the writing transaction, so concurrent changes to
-- one scope get consecutive revisions in commit order, and a rollback frees
-- its revision.
--
-- Delivery is separate and mutable: one row per event and enrolled
-- recipient app, with attempts, next attempt, lease and status. Only apps an
-- operator enrolled receive anything (none are enrolled by this migration),
-- and only for scopes they belong to: their own application stream, the
-- organization that owns them, and people who have entered them. A notice is
-- a request to re-read current authority, never a grant.
CREATE TABLE IF NOT EXISTS authority_streams (
  scope_kind text NOT NULL CHECK (scope_kind IN ('organization', 'application', 'person', 'installation')),
  scope_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (scope_kind, scope_id)
);

CREATE TABLE IF NOT EXISTS authority_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_kind text NOT NULL CHECK (scope_kind IN ('organization', 'application', 'person', 'installation')),
  scope_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  kind text NOT NULL CHECK (kind ~ '^[a-z_]+\.[a-z_]+$'),
  person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (scope_kind, scope_id, revision)
);
CREATE INDEX IF NOT EXISTS authority_events_person_idx ON authority_events (person_id, recorded_at) WHERE person_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS authority_event_recipients (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  enrolled_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS authority_event_deliveries (
  event_id uuid NOT NULL REFERENCES authority_events(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES authority_event_recipients(application_id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'refused', 'escalated')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  last_failure text CHECK (last_failure IS NULL OR last_failure ~ '^[a-z_]{1,64}$'),
  delivered_at timestamptz,
  PRIMARY KEY (event_id, application_id),
  CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS authority_event_deliveries_due
  ON authority_event_deliveries (next_attempt_at) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION append_authority_event(p_scope_kind text, p_scope_id uuid, p_kind text,
  p_person_id uuid, p_detail jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE next_revision bigint; new_event_id uuid;
BEGIN
  INSERT INTO authority_streams AS s (scope_kind, scope_id, revision)
  VALUES (p_scope_kind, p_scope_id, 1)
  ON CONFLICT (scope_kind, scope_id) DO UPDATE SET revision = s.revision + 1, updated_at = clock_timestamp()
  RETURNING s.revision INTO next_revision;
  INSERT INTO authority_events (scope_kind, scope_id, revision, kind, person_id, detail)
  VALUES (p_scope_kind, p_scope_id, next_revision, p_kind, p_person_id, p_detail)
  RETURNING id INTO new_event_id;
  INSERT INTO authority_event_deliveries (event_id, application_id)
  SELECT new_event_id, r.application_id FROM authority_event_recipients r
  WHERE (p_scope_kind = 'application' AND r.application_id = p_scope_id)
     OR (p_scope_kind = 'organization' AND EXISTS (SELECT 1 FROM applications a
           WHERE a.id = r.application_id AND a.owner_organization_id = p_scope_id))
     OR (p_scope_kind = 'person' AND EXISTS (SELECT 1 FROM application_members m
           WHERE m.application_id = r.application_id AND m.person_id = p_scope_id));
  RETURN new_event_id;
END;
$$;

-- Memberships: start, role change, end. A rejoin is a new start.
CREATE OR REPLACE FUNCTION record_membership_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'active' THEN
      PERFORM append_authority_event('organization', NEW.organization_id, 'membership.started', NEW.person_id,
        jsonb_build_object('role', NEW.role));
    END IF;
  ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
    PERFORM append_authority_event('organization', NEW.organization_id, 'membership.started', NEW.person_id,
      jsonb_build_object('role', NEW.role));
  ELSIF OLD.status = 'active' AND NEW.status <> 'active' THEN
    PERFORM append_authority_event('organization', NEW.organization_id, 'membership.ended', NEW.person_id,
      jsonb_build_object('role', OLD.role, 'reason', NEW.status));
  ELSIF NEW.status = 'active' AND NEW.role IS DISTINCT FROM OLD.role THEN
    PERFORM append_authority_event('organization', NEW.organization_id, 'membership.role_changed', NEW.person_id,
      jsonb_build_object('from', OLD.role, 'to', NEW.role));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_memberships_authority ON organization_memberships;
CREATE TRIGGER organization_memberships_authority AFTER INSERT OR UPDATE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION record_membership_authority();

CREATE OR REPLACE FUNCTION record_organization_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM append_authority_event('organization', NEW.id,
      CASE WHEN NEW.status = 'active' THEN 'organization.reactivated' ELSE 'organization.suspended' END, NULL, '{}'::jsonb);
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organizations_authority ON organizations;
CREATE TRIGGER organizations_authority AFTER UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION record_organization_authority();

-- Entry grants: granted or renewed (including a new expiry), and revoked.
-- Reaching an expiry is a point in time, not a write; readers compare
-- expires_at, and EX13 reconciles it.
CREATE OR REPLACE FUNCTION record_grant_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'revoked' AND (TG_OP = 'INSERT' OR OLD.status <> 'revoked') THEN
    PERFORM append_authority_event('application', NEW.application_id, 'grant.revoked', NEW.person_id, '{}'::jsonb);
  ELSIF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active'
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.granted_at IS DISTINCT FROM OLD.granted_at) THEN
    PERFORM append_authority_event('application', NEW.application_id, 'grant.granted', NEW.person_id,
      jsonb_build_object('expiresAt', NEW.expires_at));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS application_grants_authority ON application_grants;
CREATE TRIGGER application_grants_authority AFTER INSERT OR UPDATE ON application_grants
  FOR EACH ROW EXECUTE FUNCTION record_grant_authority();

CREATE OR REPLACE FUNCTION record_application_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM append_authority_event('application', NEW.id, 'application.status_changed', NULL,
      jsonb_build_object('from', OLD.status, 'to', NEW.status));
  END IF;
  IF NEW.owner_organization_id IS DISTINCT FROM OLD.owner_organization_id THEN
    PERFORM append_authority_event('application', NEW.id, 'application.owner_changed', NULL,
      jsonb_build_object('organizationId', NEW.owner_organization_id));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS applications_authority ON applications;
CREATE TRIGGER applications_authority AFTER UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION record_application_authority();

CREATE OR REPLACE FUNCTION record_person_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM append_authority_event('person', NEW.id,
      CASE WHEN NEW.status = 'active' THEN 'person.reactivated' ELSE 'person.suspended' END, NEW.id, '{}'::jsonb);
  END IF;
  IF NEW.session_not_before > OLD.session_not_before THEN
    PERFORM append_authority_event('person', NEW.id, 'person.sessions_ended', NEW.id,
      jsonb_build_object('notBefore', NEW.session_not_before));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS persons_authority ON persons;
CREATE TRIGGER persons_authority AFTER UPDATE ON persons
  FOR EACH ROW EXECUTE FUNCTION record_person_authority();

-- Events are history: never edited or deleted. Stream rows only advance.
CREATE OR REPLACE FUNCTION reject_authority_event_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Authority events are append-only (%)', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
DROP TRIGGER IF EXISTS authority_events_append_only ON authority_events;
CREATE TRIGGER authority_events_append_only BEFORE UPDATE OR DELETE ON authority_events
  FOR EACH ROW EXECUTE FUNCTION reject_authority_event_changes();
DROP TRIGGER IF EXISTS authority_events_no_truncate ON authority_events;
CREATE TRIGGER authority_events_no_truncate BEFORE TRUNCATE ON authority_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_authority_event_changes();

CREATE OR REPLACE FUNCTION guard_authority_stream() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.revision <> OLD.revision + 1 OR NEW.scope_kind <> OLD.scope_kind OR NEW.scope_id <> OLD.scope_id THEN
    RAISE EXCEPTION 'Authority streams only advance by one (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS authority_streams_advance_only ON authority_streams;
CREATE TRIGGER authority_streams_advance_only BEFORE UPDATE OR DELETE ON authority_streams
  FOR EACH ROW EXECUTE FUNCTION guard_authority_stream();

INSERT INTO schema_migrations(version) VALUES ('034_authority_events') ON CONFLICT (version) DO NOTHING;
