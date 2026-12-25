-- MID-005: a person may let an AI agent read, and have it ask before each
-- change. The permission itself stays "read", so a release that does not know
-- this table still never lets such an agent change anything. Additive only.
ALTER TABLE person_agent_permissions ADD COLUMN IF NOT EXISTS asks_before_change boolean NOT NULL DEFAULT false;
ALTER TABLE person_agent_permissions DROP CONSTRAINT IF EXISTS person_agent_permissions_asking;
ALTER TABLE person_agent_permissions ADD CONSTRAINT person_agent_permissions_asking CHECK (NOT asks_before_change OR access = 'read');

CREATE TABLE IF NOT EXISTS agent_change_requests (
  id uuid PRIMARY KEY,
  permission_id uuid NOT NULL REFERENCES person_agent_permissions(id) ON DELETE RESTRICT,
  -- One change, in the agent's own words. The app is told the same words.
  summary text NOT NULL CHECK (length(summary) BETWEEN 10 AND 300),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The last moment to answer.
  answer_by timestamptz NOT NULL,
  answer text CHECK (answer IN ('allowed', 'refused')),
  answered_at timestamptz,
  -- A yes counts until here, and for one pass.
  use_by timestamptz,
  used_at timestamptz,
  CONSTRAINT agent_change_requests_time CHECK (answer_by > requested_at AND answer_by <= requested_at + interval '1 day'),
  CONSTRAINT agent_change_requests_answer CHECK (num_nonnulls(answer, answered_at) IN (0, 2)
    AND (use_by IS NOT NULL) = (answer IS NOT DISTINCT FROM 'allowed')
    AND (use_by IS NULL OR (use_by > answered_at AND use_by <= answered_at + interval '1 hour'))
    AND (used_at IS NULL OR use_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS agent_change_requests_permission ON agent_change_requests(permission_id, requested_at);

ALTER TABLE machine_passes ADD COLUMN IF NOT EXISTS change_request_id uuid REFERENCES agent_change_requests(id) ON DELETE RESTRICT;

-- What was asked and answered is a record: answered once, used once, never edited or deleted.
CREATE OR REPLACE FUNCTION guard_agent_change_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Change requests of agents are never deleted'; END IF;
  IF (NEW.id, NEW.permission_id, NEW.summary, NEW.requested_at, NEW.answer_by)
    IS DISTINCT FROM (OLD.id, OLD.permission_id, OLD.summary, OLD.requested_at, OLD.answer_by)
    THEN RAISE EXCEPTION 'What an agent asked for cannot change'; END IF;
  IF OLD.answer IS NOT NULL AND (NEW.answer, NEW.answered_at, NEW.use_by) IS DISTINCT FROM (OLD.answer, OLD.answered_at, OLD.use_by)
    THEN RAISE EXCEPTION 'A recorded answer cannot change'; END IF;
  IF OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at THEN RAISE EXCEPTION 'A yes is used once'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS agent_change_requests_guard ON agent_change_requests;
CREATE TRIGGER agent_change_requests_guard BEFORE UPDATE OR DELETE ON agent_change_requests
  FOR EACH ROW EXECUTE FUNCTION guard_agent_change_request();
DROP TRIGGER IF EXISTS agent_change_requests_no_truncate ON agent_change_requests;
CREATE TRIGGER agent_change_requests_no_truncate BEFORE TRUNCATE ON agent_change_requests
  FOR EACH STATEMENT EXECUTE FUNCTION guard_agent_change_request();

-- 074 guards the other columns of a permission; whether it asks is fixed too.
CREATE OR REPLACE FUNCTION guard_agent_permission_asking() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Whether an agent asks before a change cannot change; give a new permission';
END;
$$;
DROP TRIGGER IF EXISTS person_agent_permissions_asking_guard ON person_agent_permissions;
CREATE TRIGGER person_agent_permissions_asking_guard BEFORE UPDATE ON person_agent_permissions
  FOR EACH ROW WHEN (NEW.asks_before_change IS DISTINCT FROM OLD.asks_before_change) EXECUTE FUNCTION guard_agent_permission_asking();

INSERT INTO schema_migrations(version) VALUES ('079_agent_change_requests') ON CONFLICT (version) DO NOTHING;
