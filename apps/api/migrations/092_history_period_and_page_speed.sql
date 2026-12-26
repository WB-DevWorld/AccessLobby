-- HIS-001: the owner can set how long the general history is kept. The API's own
-- role still may not delete from these tables: remove_old_history runs as their
-- owner, takes no period from the caller, and the triggers refuse every row
-- younger than one year whoever asks. No row in history_period: keep everything.
CREATE TABLE IF NOT EXISTS history_period (
  only_one boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  years integer NOT NULL CHECK (years BETWEEN 1 AND 20)
);
CREATE OR REPLACE FUNCTION guard_old_history_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.occurred_at <= clock_timestamp() - interval '1 year' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'History event records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS operator_audit_events_append_only ON operator_audit_events;
CREATE TRIGGER operator_audit_events_append_only BEFORE UPDATE OR DELETE ON operator_audit_events
  FOR EACH ROW EXECUTE FUNCTION guard_old_history_event();
DROP TRIGGER IF EXISTS application_events_append_only ON application_events;
CREATE TRIGGER application_events_append_only BEFORE UPDATE OR DELETE ON application_events
  FOR EACH ROW EXECUTE FUNCTION guard_old_history_event();
DROP TRIGGER IF EXISTS organization_events_append_only ON organization_events;
CREATE TRIGGER organization_events_append_only BEFORE UPDATE OR DELETE ON organization_events
  FOR EACH ROW EXECUTE FUNCTION guard_old_history_event();

-- Oldest first, at most p_limit from each table. Rows are numbered in the order
-- they were written, so the first ones by id are the oldest and no index is needed.
CREATE OR REPLACE FUNCTION remove_old_history(p_limit integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  before timestamptz := (SELECT clock_timestamp() - make_interval(years => years) FROM history_period);
  most integer := least(greatest(p_limit, 0), 5000);
  removed integer := 0;
  gone integer;
BEGIN
  IF before IS NULL THEN RETURN 0; END IF;
  DELETE FROM operator_audit_events WHERE id IN (SELECT e.id FROM (SELECT id, occurred_at FROM operator_audit_events ORDER BY id LIMIT most) e WHERE e.occurred_at < before);
  GET DIAGNOSTICS gone = ROW_COUNT; removed := removed + gone;
  DELETE FROM application_events WHERE id IN (SELECT e.id FROM (SELECT id, occurred_at FROM application_events ORDER BY id LIMIT most) e WHERE e.occurred_at < before);
  GET DIAGNOSTICS gone = ROW_COUNT; removed := removed + gone;
  DELETE FROM organization_events WHERE id IN (SELECT e.id FROM (SELECT id, occurred_at FROM organization_events ORDER BY id LIMIT most) e WHERE e.occurred_at < before);
  GET DIAGNOSTICS gone = ROW_COUNT; removed := removed + gone;
  RETURN removed;
END;
$$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION remove_old_history(integer) SET search_path = %I, pg_temp', current_schema());
END $$;

-- SPD-001: how fast pages were for visitors, as counts per day. No person, address
-- or browser: only one of a fixed list of pages, phone or computer, and a step.
CREATE TABLE IF NOT EXISTS page_speed_days (
  day date NOT NULL,
  page text NOT NULL CHECK (length(page) BETWEEN 1 AND 40),
  device text NOT NULL CHECK (device IN ('phone', 'computer')),
  metric text NOT NULL CHECK (metric IN ('load', 'reply', 'shift')),
  step smallint NOT NULL CHECK (step BETWEEN 0 AND 20),
  visits bigint NOT NULL CHECK (visits > 0),
  PRIMARY KEY (day, page, device, metric, step)
);

INSERT INTO schema_migrations(version) VALUES ('092_history_period_and_page_speed') ON CONFLICT (version) DO NOTHING;
