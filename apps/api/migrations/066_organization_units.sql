-- UNIT-001: an organization arranges itself into branches, departments and
-- teams. Units belong to the whole organization (an app's own groups,
-- ASSIGN-001, belong to one installation). A unit can sit inside another. A
-- person belongs to a unit through an active membership of the organization;
-- each stay is one row, so leaving and coming back never rewrites history.
-- A unit, or leading one, gives no role and no app access. Depends only on
-- tables released up to 032. Expand-only: new tables, guards and one trigger.
CREATE TABLE IF NOT EXISTS organization_units (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  parent_id uuid,
  kind text NOT NULL CHECK (kind IN ('branch', 'department', 'team')),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK (parent_id <> id),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  UNIQUE (id, organization_id),
  -- A unit can never sit inside another organization's unit.
  FOREIGN KEY (parent_id, organization_id) REFERENCES organization_units (id, organization_id) ON DELETE RESTRICT
);
-- Two open units in the same place cannot share a name.
CREATE UNIQUE INDEX IF NOT EXISTS organization_units_open_name ON organization_units
  (organization_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_units_parent_idx ON organization_units (parent_id) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS organization_unit_members (
  id uuid PRIMARY KEY,
  unit_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  person_id uuid NOT NULL,
  is_lead boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  added_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('removed', 'membership_ended', 'unit_closed')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (unit_id, organization_id) REFERENCES organization_units (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, person_id) REFERENCES organization_memberships (organization_id, person_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_unit_members_one_open
  ON organization_unit_members (unit_id, person_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_unit_members_person_idx
  ON organization_unit_members (person_id, organization_id) WHERE ended_at IS NULL;

-- What changed, by whom, with the unit's name and place at that moment.
CREATE TABLE IF NOT EXISTS organization_unit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  actor_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  target_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('unit.created', 'unit.renamed', 'unit.moved', 'unit.closed',
    'member.added', 'member.removed', 'lead.set', 'lead.cleared')),
  name text NOT NULL,
  parent_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (unit_id, organization_id) REFERENCES organization_units (id, organization_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS organization_unit_events_unit_idx ON organization_unit_events (unit_id, occurred_at DESC);

-- History is never rewritten: a closed unit and an ended stay do not change
-- again, a stay keeps its unit, person and start, and nothing is deleted.
CREATE OR REPLACE FUNCTION guard_organization_unit_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kept boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'organization_units' THEN
    kept := OLD.closed_at IS NULL AND NEW.id = OLD.id AND NEW.organization_id = OLD.organization_id AND NEW.kind = OLD.kind
      AND NEW.created_by = OLD.created_by AND NEW.created_at = OLD.created_at AND NEW.revision = OLD.revision + 1;
  ELSIF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'organization_unit_members' THEN
    kept := OLD.ended_at IS NULL AND (to_jsonb(NEW) - ARRAY['is_lead', 'ended_at', 'ended_by', 'end_reason'])
      = (to_jsonb(OLD) - ARRAY['is_lead', 'ended_at', 'ended_by', 'end_reason']);
  END IF;
  IF NOT kept THEN
    RAISE EXCEPTION 'Organization unit history is kept (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_units_guard ON organization_units;
CREATE TRIGGER organization_units_guard BEFORE UPDATE OR DELETE ON organization_units
  FOR EACH ROW EXECUTE FUNCTION guard_organization_unit_history();
DROP TRIGGER IF EXISTS organization_unit_members_guard ON organization_unit_members;
CREATE TRIGGER organization_unit_members_guard BEFORE UPDATE OR DELETE ON organization_unit_members
  FOR EACH ROW EXECUTE FUNCTION guard_organization_unit_history();
DROP TRIGGER IF EXISTS organization_unit_events_guard ON organization_unit_events;
CREATE TRIGGER organization_unit_events_guard BEFORE UPDATE OR DELETE ON organization_unit_events
  FOR EACH ROW EXECUTE FUNCTION guard_organization_unit_history();

-- Leaving or being removed from the organization ends every unit stay, for
-- every writer including the previous API release. Rejoining restores none.
CREATE OR REPLACE FUNCTION end_unit_stays_for_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'active' AND NEW.status <> 'active' THEN
    UPDATE organization_unit_members SET ended_at = clock_timestamp(), end_reason = 'membership_ended'
    WHERE organization_id = NEW.organization_id AND person_id = NEW.person_id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_memberships_end_unit_stays ON organization_memberships;
CREATE TRIGGER organization_memberships_end_unit_stays AFTER UPDATE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION end_unit_stays_for_membership();

INSERT INTO schema_migrations(version) VALUES ('066_organization_units') ON CONFLICT (version) DO NOTHING;
