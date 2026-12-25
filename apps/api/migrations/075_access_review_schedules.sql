-- AREV-002: regular access reviews. An installation's owners and
-- administrators set how often a review starts by itself (every 30 to 365
-- days), how long reviewers have, and what happens to what nobody reviewed.
-- A review past its due date closes by itself and applies that rule; such a
-- close has no person (closed_by stays empty). Expand-only: one new table,
-- one nullable column on access_reviews, a guard and an event trigger.
CREATE TABLE IF NOT EXISTS access_review_schedules (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 100),
  every_days integer NOT NULL CHECK (every_days BETWEEN 30 AND 365),
  due_in_days integer NOT NULL CHECK (due_in_days BETWEEN 1 AND 90),
  on_missed text NOT NULL CHECK (on_missed IN ('keep', 'end')),
  next_start_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK (due_in_days < every_days),
  CHECK (ended_by IS NULL OR ended_at IS NOT NULL),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS access_review_schedules_one_active
  ON access_review_schedules (installation_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS access_review_schedules_due
  ON access_review_schedules (next_start_at) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS access_reviews_open_due
  ON access_reviews (due_at) WHERE state = 'open';

-- The review a schedule started; empty for one a person started.
ALTER TABLE access_reviews ADD COLUMN IF NOT EXISTS schedule_id uuid REFERENCES access_review_schedules(id) ON DELETE RESTRICT;

-- A schedule only moves its next start forward or ends, once. It is never deleted.
CREATE OR REPLACE FUNCTION guard_access_review_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Access review schedules are kept' USING ERRCODE = '55000';
  END IF;
  IF OLD.ended_at IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['next_start_at', 'ended_at', 'ended_by']) <> (to_jsonb(OLD) - ARRAY['next_start_at', 'ended_at', 'ended_by'])
     OR NEW.next_start_at < OLD.next_start_at THEN
    RAISE EXCEPTION 'An access review schedule only moves forward or ends once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS access_review_schedules_guard ON access_review_schedules;
CREATE TRIGGER access_review_schedules_guard BEFORE UPDATE OR DELETE ON access_review_schedules
  FOR EACH ROW EXECUTE FUNCTION guard_access_review_schedule();

CREATE OR REPLACE FUNCTION record_access_review_schedule_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) THEN
    PERFORM append_authority_event('installation', NEW.installation_id,
      CASE WHEN TG_OP = 'INSERT' THEN 'access_review_schedule.set' ELSE 'access_review_schedule.ended' END, NULL,
      jsonb_build_object('scheduleId', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS access_review_schedules_authority ON access_review_schedules;
CREATE TRIGGER access_review_schedules_authority AFTER INSERT OR UPDATE ON access_review_schedules
  FOR EACH ROW EXECUTE FUNCTION record_access_review_schedule_authority();

INSERT INTO schema_migrations(version) VALUES ('075_access_review_schedules') ON CONFLICT (version) DO NOTHING;
