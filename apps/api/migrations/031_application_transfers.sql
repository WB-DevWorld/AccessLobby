-- OWN-002 (audit EX03): the person who owns a personal app can hand it to
-- an organization. The organization's owners or administrators accept or
-- decline; nothing changes until then. A request lasts 7 days, one pending
-- request per app. Accepting sets applications.owner_organization_id, which
-- now also advances the review revision (a new owner is a new configuration
-- for review) and, through it, the administration version.
CREATE TABLE IF NOT EXISTS application_transfers (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  from_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  to_organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK (status NOT IN ('accepted', 'declined') OR decided_by IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS application_transfers_one_pending
  ON application_transfers (application_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS application_transfers_organization
  ON application_transfers (to_organization_id, status, created_at);

-- A new owner is a new configuration for review. Earlier functions stay
-- byte-identical (the rollback rehearsal requires it), so a separate trigger
-- runs after applications_review_revision (name order) and before
-- zz_application_administration_version, which then sees the new revision.
CREATE OR REPLACE FUNCTION bump_application_review_revision_for_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_organization_id IS DISTINCT FROM OLD.owner_organization_id THEN
    NEW.review_revision := NEW.review_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS applications_review_revision_owner ON applications;
CREATE TRIGGER applications_review_revision_owner BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION bump_application_review_revision_for_owner();

INSERT INTO schema_migrations(version) VALUES ('031_application_transfers') ON CONFLICT (version) DO NOTHING;
