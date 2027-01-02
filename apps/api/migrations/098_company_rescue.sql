-- OWN-003: a way forward for a company whose owner is gone. An administrator
-- asks to become an owner and proves that they act for the company: with a DNS
-- code on an address it proved earlier, or with a code sent to a contact it
-- named earlier. Everyone who manages the company has 30 days to object, an
-- owner who comes back ends it, and two operators approve.
-- OWN-004: a company of three people or more has an owner and at least two more
-- people who can manage it. The database keeps the date by which a company that
-- has fewer must name them. Expand-only; the previous release ignores all this.
CREATE TABLE IF NOT EXISTS organization_owner_requests (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  asked_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('proof', 'proven', 'waiting', 'completed', 'undone', 'withdrawn', 'objected',
    'owner_active', 'code_refused', 'declined', 'expired')),
  proof_kind text NOT NULL CHECK (proof_kind IN ('website', 'contact')),
  -- The website's host name, or which contact: billing, technical or security. Never an email address.
  proof_target text NOT NULL CHECK (length(proof_target) BETWEEN 1 AND 253),
  application_id uuid REFERENCES applications(id) ON DELETE RESTRICT,
  -- Kept only until the proof is given or the request ends.
  code text CHECK (length(code) BETWEEN 8 AND 60),
  wrong_codes integer NOT NULL DEFAULT 0 CHECK (wrong_codes BETWEEN 0 AND 5),
  earlier_owners uuid[] NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  code_sent_at timestamptz,
  proven_at timestamptz,
  notified_at timestamptz,
  notified_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  wait_ends_at timestamptz,
  completed_at timestamptz,
  undo_until timestamptz,
  closed_at timestamptz,
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  reference text CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  CHECK (expires_at > requested_at),
  CHECK ((proof_kind = 'website') = (application_id IS NOT NULL)),
  CHECK ((status = 'proof') = (code IS NOT NULL)),
  CHECK (status NOT IN ('proven', 'waiting', 'completed', 'undone') OR proven_at IS NOT NULL),
  CHECK ((notified_at IS NULL) = (notified_by IS NULL) AND (notified_at IS NULL) = (wait_ends_at IS NULL)),
  CHECK (wait_ends_at IS NULL OR wait_ends_at > notified_at),
  CHECK (status NOT IN ('waiting', 'completed', 'undone') OR notified_at IS NOT NULL),
  CHECK ((status IN ('completed', 'undone')) = (completed_at IS NOT NULL) AND (completed_at IS NULL) = (undo_until IS NULL)),
  CHECK ((status IN ('proof', 'proven', 'waiting')) = (closed_at IS NULL)),
  CHECK (status NOT IN ('completed', 'declined') OR (closed_by IS NOT NULL AND reference IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_owner_requests_one_open
  ON organization_owner_requests (organization_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_owner_requests_organization
  ON organization_owner_requests (organization_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS organization_owner_requests_queue
  ON organization_owner_requests (requested_at, id);
CREATE INDEX IF NOT EXISTS organization_owner_requests_person
  ON organization_owner_requests (asked_by, requested_at);
-- Asked at every sign-in: is this person an owner in one of these?
CREATE INDEX IF NOT EXISTS organization_owner_requests_owners
  ON organization_owner_requests USING gin (earlier_owners);
ALTER TABLE organization_owner_requests ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'organization_owner_requests'::regclass AND polname = 'one_organization_at_a_time') THEN
    CREATE POLICY one_organization_at_a_time ON organization_owner_requests
      USING ((SELECT nullif(current_setting('accesslobby.organization_id', true), '')) IS NULL
        OR organization_id = (SELECT nullif(current_setting('accesslobby.organization_id', true), ''))::uuid);
  END IF;
END $$;

-- One row for each approving operator: the key makes two approvals by one
-- person impossible. How many are needed is policy in src/owner-requests.ts.
CREATE TABLE IF NOT EXISTS organization_owner_request_approvals (
  request_id uuid NOT NULL REFERENCES organization_owner_requests(id) ON DELETE RESTRICT,
  approved_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (request_id, approved_by)
);

-- NULL while the company has enough people who can manage it.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS managers_due_at timestamptz;
-- An administrator who cannot name a replacement may announce that they leave.
ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS leaving_announced_at timestamptz;

-- Guests and suppliers are not the company's own people, so they do not count.
CREATE OR REPLACE FUNCTION organization_lacks_managers(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT count(*) >= 3 AND count(*) FILTER (WHERE m.role IN ('owner', 'administrator')) < 3
  FROM organization_memberships m WHERE m.organization_id = target AND m.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM organization_membership_periods p JOIN organization_external_participants x ON x.term_id = p.id
      WHERE p.organization_id = m.organization_id AND p.person_id = m.person_id AND p.ended_at IS NULL AND x.ended_at IS NULL)
$$;

-- Growing to three people gives 30 days; losing somebody gives 14. A date that
-- already runs is never moved, so leaving and joining again cannot extend it.
CREATE OR REPLACE FUNCTION keep_managers_due() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lost boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'organization_memberships' AND TG_OP = 'UPDATE' THEN
    lost := OLD.status = 'active' AND OLD.role IN ('owner', 'administrator') AND (NEW.status <> 'active' OR NEW.role = 'member');
  END IF;
  IF organization_lacks_managers(NEW.organization_id) THEN
    UPDATE organizations SET managers_due_at = clock_timestamp() + CASE WHEN lost THEN interval '14 days' ELSE interval '30 days' END
      WHERE id = NEW.organization_id AND managers_due_at IS NULL;
  ELSE
    UPDATE organizations SET managers_due_at = NULL WHERE id = NEW.organization_id AND managers_due_at IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$$;
-- "zz": after the trigger that opens and closes membership periods, which this one reads.
DROP TRIGGER IF EXISTS zz_organization_memberships_managers ON organization_memberships;
CREATE TRIGGER zz_organization_memberships_managers AFTER INSERT OR UPDATE OF status, role ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION keep_managers_due();
DROP TRIGGER IF EXISTS zz_organization_external_participants_managers ON organization_external_participants;
CREATE TRIGGER zz_organization_external_participants_managers AFTER INSERT OR UPDATE ON organization_external_participants
  FOR EACH ROW EXECUTE FUNCTION keep_managers_due();

-- Companies that already have three people or more get 30 days from this install.
UPDATE organizations SET managers_due_at = clock_timestamp() + interval '30 days'
  WHERE managers_due_at IS NULL AND organization_lacks_managers(id);

INSERT INTO schema_migrations(version) VALUES ('098_company_rescue') ON CONFLICT (version) DO NOTHING;
