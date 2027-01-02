-- OWN-006: every organization has at least two owners. It may start with one
-- and has 90 days to name the second. The database keeps the date by which an
-- organization with fewer must have two, beside the date of OWN-004 (098),
-- which is about owners and administrators together and stays as it is.
-- After the date the organization is frozen: src/organization-owners.ts sets its
-- status to 'suspended', which every reader already honours (ORG-003), and marks
-- it with owners_frozen_at. Here a second owner lifts the freeze at once.
-- Expand-only: three empty columns, and functions and triggers with names of
-- their own. The previous release keeps honouring a freeze but cannot lift one;
-- docs/runbooks/second-owner-freeze.md says what to do before going back.

-- NULL while the organization has two owners or more.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS owners_due_at timestamptz;
-- Set while the organization is frozen for want of a second owner.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS owners_frozen_at timestamptz;
-- When the last freeze ended: overdue access reviews wait some days after it.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS owners_unfrozen_at timestamptz;

-- ORG-003: an operator's decision stands beside a freeze and outlives it.
CREATE OR REPLACE FUNCTION organization_suspended_by_operator(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT c.status = 'suspended' FROM organization_standing_changes c
    WHERE c.organization_id = target ORDER BY c.version DESC LIMIT 1), false)
$$;
-- Active, or only frozen: people may still be invited, join and become owner.
CREATE OR REPLACE FUNCTION organization_takes_people(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT o.status = 'active' OR (o.owners_frozen_at IS NOT NULL AND NOT organization_suspended_by_operator(o.id))
    FROM organizations o WHERE o.id = target), false)
$$;

-- Guests and suppliers are not the organization's own people. An owner whose
-- account is suspended still counts here: accounts change without a lock on
-- their organizations, so src/organization-owners.ts looks at that when it reads.
CREATE OR REPLACE FUNCTION organization_lacks_owners(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT count(*) < 2 FROM organization_memberships m
  WHERE m.organization_id = target AND m.status = 'active' AND m.role = 'owner'
    AND NOT EXISTS (SELECT 1 FROM organization_membership_periods p JOIN organization_external_participants x ON x.term_id = p.id
      WHERE p.organization_id = m.organization_id AND p.person_id = m.person_id AND p.ended_at IS NULL AND x.ended_at IS NULL)
$$;
-- The same, but only owners whose account works. This decides when a freeze ends.
CREATE OR REPLACE FUNCTION organization_working_owners(target uuid) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM organization_memberships m JOIN persons w ON w.id = m.person_id AND w.status = 'active'
  WHERE m.organization_id = target AND m.status = 'active' AND m.role = 'owner'
    AND NOT EXISTS (SELECT 1 FROM organization_membership_periods p JOIN organization_external_participants x ON x.term_id = p.id
      WHERE p.organization_id = m.organization_id AND p.person_id = m.person_id AND p.ended_at IS NULL AND x.ended_at IS NULL)
$$;
CREATE OR REPLACE FUNCTION lift_owner_freeze(target uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE organizations SET owners_frozen_at = NULL, owners_unfrozen_at = clock_timestamp(),
    status = CASE WHEN organization_suspended_by_operator(id) THEN 'suspended' ELSE 'active' END
  WHERE id = target AND owners_frozen_at IS NOT NULL AND organization_working_owners(id) >= 2
$$;

-- A new organization gets 90 days. One that drops back to a single owner gets
-- 30, or what is left of its first 90 if that is longer. A date that already
-- runs is never moved here.
CREATE OR REPLACE FUNCTION keep_owners_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF organization_lacks_owners(NEW.organization_id) THEN
    UPDATE organizations SET owners_due_at = greatest(created_at + interval '90 days', clock_timestamp() + interval '30 days')
      WHERE id = NEW.organization_id AND owners_due_at IS NULL;
  ELSE
    UPDATE organizations SET owners_due_at = NULL WHERE id = NEW.organization_id AND owners_due_at IS NOT NULL;
    PERFORM lift_owner_freeze(NEW.organization_id);
  END IF;
  RETURN NULL;
END;
$$;
-- "zz": after the trigger that opens and closes membership periods, which this one reads.
DROP TRIGGER IF EXISTS zz_organization_memberships_owners ON organization_memberships;
CREATE TRIGGER zz_organization_memberships_owners AFTER INSERT OR UPDATE OF status, role ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION keep_owners_due();
DROP TRIGGER IF EXISTS zz_organization_external_participants_owners ON organization_external_participants;
CREATE TRIGGER zz_organization_external_participants_owners AFTER INSERT OR UPDATE ON organization_external_participants
  FOR EACH ROW EXECUTE FUNCTION keep_owners_due();

-- Organizations from before the rule get 90 days from the first install. Only
-- empty dates are filled: every later install runs this file again.
UPDATE organizations SET owners_due_at = clock_timestamp() + interval '90 days'
  WHERE owners_due_at IS NULL AND organization_lacks_owners(id);

INSERT INTO schema_migrations(version) VALUES ('103_second_owner') ON CONFLICT (version) DO NOTHING;
