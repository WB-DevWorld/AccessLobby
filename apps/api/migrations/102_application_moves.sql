-- OWN-005: an organization's app can move to another organization or to a
-- person. Both sides agree, a second owner agrees where the organization has
-- one, and the move finishes only after a waiting time in which any owner of
-- the old organization can cancel it. Moves into an organization from a person
-- stay in application_transfers (031). Additive only: one new table, its guard
-- and indexes; nothing earlier changes.
CREATE TABLE IF NOT EXISTS application_moves (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  from_organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  to_organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  to_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  -- Fixed when the move starts: true when the old organization had another owner then.
  second_owner_needed boolean NOT NULL,
  second_owner_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  second_owner_at timestamptz,
  accepted_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  accepted_at timestamptz,
  status text NOT NULL CHECK (status IN ('agreeing', 'waiting', 'completed', 'cancelled', 'declined', 'expired', 'stopped')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Agreement must be complete by then.
  expires_at timestamptz NOT NULL,
  -- Set once everyone has agreed; the move finishes at this moment unless cancelled.
  -- 'stopped': it could no longer finish then (the app or a side changed).
  completes_at timestamptz,
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  closed_at timestamptz,
  CHECK (num_nonnulls(to_organization_id, to_person_id) = 1),
  CHECK (to_organization_id IS DISTINCT FROM from_organization_id),
  CHECK (expires_at > created_at),
  CHECK ((second_owner_by IS NULL) = (second_owner_at IS NULL) AND (second_owner_by IS NULL OR second_owner_needed)),
  CHECK (second_owner_by IS DISTINCT FROM requested_by),
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL)),
  CHECK ((status IN ('agreeing', 'waiting')) = (closed_at IS NULL)),
  CHECK (status NOT IN ('waiting', 'completed') OR completes_at IS NOT NULL),
  CHECK (status <> 'agreeing' OR completes_at IS NULL),
  CHECK (status NOT IN ('waiting', 'completed') OR (accepted_by IS NOT NULL AND (second_owner_by IS NOT NULL OR NOT second_owner_needed))),
  CHECK (status NOT IN ('cancelled', 'declined') OR closed_by IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS application_moves_one_open ON application_moves (application_id) WHERE status IN ('agreeing', 'waiting');
CREATE INDEX IF NOT EXISTS application_moves_from ON application_moves (from_organization_id, status);
CREATE INDEX IF NOT EXISTS application_moves_to_organization ON application_moves (to_organization_id, status) WHERE to_organization_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS application_moves_to_person ON application_moves (to_person_id, status) WHERE to_person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS application_moves_due ON application_moves (completes_at) WHERE status = 'waiting';

-- Who and where never change; a closed move stays closed; each agreement is
-- given once. Rows are never deleted.
CREATE OR REPLACE FUNCTION guard_application_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'App moves are never removed' USING ERRCODE = '55000';
  END IF;
  IF (NEW.id, NEW.application_id, NEW.from_organization_id, NEW.to_organization_id, NEW.to_person_id, NEW.requested_by,
         NEW.second_owner_needed, NEW.created_at, NEW.expires_at)
        IS DISTINCT FROM (OLD.id, OLD.application_id, OLD.from_organization_id, OLD.to_organization_id, OLD.to_person_id, OLD.requested_by,
         OLD.second_owner_needed, OLD.created_at, OLD.expires_at)
     OR OLD.status NOT IN ('agreeing', 'waiting')
     OR (OLD.status = 'waiting' AND NEW.status NOT IN ('waiting', 'completed', 'cancelled', 'stopped'))
     OR (OLD.second_owner_by IS NOT NULL AND (NEW.second_owner_by, NEW.second_owner_at) IS DISTINCT FROM (OLD.second_owner_by, OLD.second_owner_at))
     OR (OLD.accepted_by IS NOT NULL AND (NEW.accepted_by, NEW.accepted_at) IS DISTINCT FROM (OLD.accepted_by, OLD.accepted_at))
     OR (OLD.completes_at IS NOT NULL AND NEW.completes_at IS DISTINCT FROM OLD.completes_at) THEN
    RAISE EXCEPTION 'An app move only moves forward' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS application_moves_guard ON application_moves;
CREATE TRIGGER application_moves_guard BEFORE UPDATE OR DELETE ON application_moves
  FOR EACH ROW EXECUTE FUNCTION guard_application_move();
DROP TRIGGER IF EXISTS application_moves_no_truncate ON application_moves;
CREATE TRIGGER application_moves_no_truncate BEFORE TRUNCATE ON application_moves
  FOR EACH STATEMENT EXECUTE FUNCTION guard_application_move();

INSERT INTO schema_migrations(version) VALUES ('102_application_moves') ON CONFLICT (version) DO NOTHING;
