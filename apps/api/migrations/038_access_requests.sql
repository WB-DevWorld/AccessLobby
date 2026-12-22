-- AREQ-001: a member asks for a capability in their organization's
-- installation of an app; one of its owners or administrators, never the
-- asker, approves or declines. Approval adds an ordinary direct reason
-- (ASSIGN-001) with its own expiry, so nothing else changes how access is
-- worked out. A request lives 14 days; afterwards it reads as expired with
-- no write. Expand-only: one new table, its guard and its event trigger.
CREATE TABLE IF NOT EXISTS organization_access_requests (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  term_id uuid NOT NULL,
  capability text NOT NULL REFERENCES organization_capabilities(capability) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  requested_days integer NOT NULL CHECK (requested_days BETWEEN 1 AND 400),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'approved', 'declined', 'cancelled')),
  requested_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) BETWEEN 1 AND 500),
  assignment_id uuid REFERENCES organization_assignments(id) ON DELETE RESTRICT,
  CHECK (expires_at > requested_at),
  CHECK ((state = 'requested') = (decided_at IS NULL)),
  CHECK ((state = 'approved') = (assignment_id IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> requested_by OR state = 'cancelled'),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_access_requests_one_open
  ON organization_access_requests (installation_id, term_id, capability) WHERE state = 'requested';
CREATE INDEX IF NOT EXISTS organization_access_requests_open_idx
  ON organization_access_requests (installation_id, requested_at) WHERE state = 'requested';

-- A request is decided once; nothing else about it changes and none is deleted.
CREATE OR REPLACE FUNCTION guard_access_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state <> 'requested' OR NEW.state = 'requested'
     OR (to_jsonb(NEW) - ARRAY['state', 'decided_by', 'decided_at', 'decision_note', 'assignment_id'])
        <> (to_jsonb(OLD) - ARRAY['state', 'decided_by', 'decided_at', 'decision_note', 'assignment_id']) THEN
    RAISE EXCEPTION 'An access request is decided only once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_access_requests_guard ON organization_access_requests;
CREATE TRIGGER organization_access_requests_guard BEFORE UPDATE OR DELETE ON organization_access_requests
  FOR EACH ROW EXECUTE FUNCTION guard_access_request();

CREATE OR REPLACE FUNCTION record_access_request_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM append_authority_event('installation', NEW.installation_id, 'access_request.' || NEW.state, NEW.requested_by,
    jsonb_build_object('requestId', NEW.id, 'termId', NEW.term_id, 'capability', NEW.capability));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_access_requests_authority ON organization_access_requests;
CREATE TRIGGER organization_access_requests_authority AFTER INSERT OR UPDATE ON organization_access_requests
  FOR EACH ROW EXECUTE FUNCTION record_access_request_authority();

INSERT INTO schema_migrations(version) VALUES ('038_access_requests') ON CONFLICT (version) DO NOTHING;
