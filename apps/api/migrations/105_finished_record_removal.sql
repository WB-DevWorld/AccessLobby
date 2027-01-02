-- RET-001: records that have done their work go by themselves. The periods are
-- here, not in a setting, and no caller can name a table, a row or a date.
-- Expand-only: one function, two guards that now let old rows go, and indexes.

-- A change notice may go once it is 12 months old. The newest of its stream stays.
CREATE OR REPLACE FUNCTION guard_old_authority_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.recorded_at <= clock_timestamp() - interval '12 months'
    AND EXISTS (SELECT 1 FROM authority_streams s WHERE s.scope_kind = OLD.scope_kind AND s.scope_id = OLD.scope_id AND s.revision > OLD.revision) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Authority events are append-only (%)', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
DROP TRIGGER IF EXISTS authority_events_append_only ON authority_events;
CREATE TRIGGER authority_events_append_only BEFORE UPDATE OR DELETE ON authority_events
  FOR EACH ROW EXECUTE FUNCTION guard_old_authority_event();

-- When an access request stopped mattering: the access it gave ended, it was
-- answered, or its time ran out.
CREATE OR REPLACE FUNCTION access_request_ended_at(p_state text, p_expires timestamptz, p_decided timestamptz, p_assignment uuid)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_state = 'requested' THEN p_expires
    WHEN p_assignment IS NULL THEN p_decided
    ELSE greatest(p_decided, (SELECT least(a.ended_at, a.expires_at) FROM organization_assignments a WHERE a.id = p_assignment)) END;
$$;
CREATE OR REPLACE FUNCTION guard_old_access_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF access_request_ended_at(OLD.state, OLD.expires_at, OLD.decided_at, OLD.assignment_id) <= clock_timestamp() - interval '12 months' THEN RETURN OLD; END IF;
  ELSIF OLD.state = 'requested' AND NEW.state <> 'requested'
     AND (to_jsonb(NEW) - ARRAY['state', 'decided_by', 'decided_at', 'decision_note', 'assignment_id'])
        = (to_jsonb(OLD) - ARRAY['state', 'decided_by', 'decided_at', 'decision_note', 'assignment_id']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'An access request is decided only once' USING ERRCODE = '55000';
END;
$$;
DROP TRIGGER IF EXISTS organization_access_requests_guard ON organization_access_requests;
CREATE TRIGGER organization_access_requests_guard BEFORE UPDATE OR DELETE ON organization_access_requests
  FOR EACH ROW EXECUTE FUNCTION guard_old_access_request();

CREATE INDEX IF NOT EXISTS authority_events_recorded ON authority_events (recorded_at);
CREATE INDEX IF NOT EXISTS organization_departure_apps_notice ON organization_departure_apps (notice_event_id) WHERE notice_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS organization_access_requests_asked ON organization_access_requests (requested_at);

-- Removes at most p_limit rows of each table and returns how many of each kind went.
CREATE OR REPLACE FUNCTION remove_finished_records(p_limit integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  most integer := least(greatest(p_limit, 0), 5000);
  month_ago timestamptz := clock_timestamp() - interval '30 days';
  year_ago timestamptz := clock_timestamp() - interval '12 months';
  sessions integer := 0; entry integer; access integer; notices integer; jobs integer; gone integer;
  old_notices uuid[];
BEGIN
  -- What a person sees of their own sessions for 30 days, and the markers that make a repeated "end" harmless.
  DELETE FROM account_security_events WHERE id IN (SELECT e.id FROM account_security_events e WHERE e.occurred_at < month_ago ORDER BY e.id LIMIT most FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS gone = ROW_COUNT; sessions := sessions + gone;
  DELETE FROM account_session_endings WHERE handle IN (SELECT e.handle FROM account_session_endings e WHERE e.ended_at < month_ago LIMIT most FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS gone = ROW_COUNT; sessions := sessions + gone;
  DELETE FROM console_session_endings WHERE handle IN (SELECT e.handle FROM console_session_endings e WHERE e.ended_at < month_ago LIMIT most FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS gone = ROW_COUNT; sessions := sessions + gone;

  -- A question to an app's managers: 30 days after a no, or 30 days after its own
  -- 30 days ran out. One answered with a yes stays: its name is how managers know who they let in.
  DELETE FROM application_entry_requests WHERE (application_id, person_id) IN (
    SELECT r.application_id, r.person_id FROM application_entry_requests r
    WHERE (r.declined_at < month_ago OR (r.declined_at IS NULL AND r.requested_at < month_ago - interval '30 days'))
      AND NOT EXISTS (SELECT 1 FROM application_grants g WHERE g.application_id = r.application_id AND g.person_id = r.person_id AND g.granted_at >= r.requested_at)
    LIMIT most FOR UPDATE OF r SKIP LOCKED);
  GET DIAGNOSTICS entry = ROW_COUNT;

  DELETE FROM organization_access_requests WHERE id IN (
    SELECT r.id FROM organization_access_requests r WHERE r.requested_at < year_ago
      AND access_request_ended_at(r.state, r.expires_at, r.decided_at, r.assignment_id) < year_ago
    ORDER BY r.requested_at LIMIT most FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS access = ROW_COUNT;

  -- Never one that an app has not received, the newest of its stream, or the proof of a departure.
  old_notices := ARRAY(SELECT e.id FROM authority_events e
    JOIN authority_streams s ON s.scope_kind = e.scope_kind AND s.scope_id = e.scope_id AND s.revision > e.revision
    WHERE e.recorded_at < year_ago
      AND NOT EXISTS (SELECT 1 FROM authority_event_deliveries d WHERE d.event_id = e.id AND d.status <> 'delivered')
      AND NOT EXISTS (SELECT 1 FROM organization_departure_apps x WHERE x.notice_event_id = e.id)
    ORDER BY e.recorded_at LIMIT most);
  DELETE FROM authority_event_deliveries WHERE event_id = ANY(old_notices);
  DELETE FROM authority_events WHERE id = ANY(old_notices);
  GET DIAGNOSTICS notices = ROW_COUNT;

  -- Never a job that waits or runs, the newest of its app, or the one the app was activated by.
  DELETE FROM application_activation_jobs WHERE id IN (
    SELECT j.id FROM application_activation_jobs j
    WHERE j.status IN ('succeeded', 'failed') AND j.updated_at < year_ago
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.activation_job_id = j.id)
      AND EXISTS (SELECT 1 FROM application_activation_jobs n WHERE n.application_id = j.application_id AND (n.created_at, n.id) > (j.created_at, j.id))
    LIMIT most FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS jobs = ROW_COUNT;

  RETURN jsonb_build_object('sessions', sessions, 'entryRequests', entry, 'accessRequests', access, 'notices', notices, 'jobs', jobs);
END;
$$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION remove_finished_records(integer) SET search_path = %I, pg_temp', current_schema());
END $$;

INSERT INTO schema_migrations(version) VALUES ('105_finished_record_removal') ON CONFLICT (version) DO NOTHING;
