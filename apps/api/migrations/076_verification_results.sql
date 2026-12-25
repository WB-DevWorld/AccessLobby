-- VER-001: results that ZeroTrust Verify, the verification service, sends about
-- a person's identity or an organization's type (ADR 024 section 6). Only the
-- outcome and the service's own opaque references: no document, registration
-- number, name or background check. Unused while VERIFICATION_SERVICE_ID is
-- not set. Additive only.
CREATE TABLE IF NOT EXISTS verification_results (
  id uuid PRIMARY KEY,
  person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  aspect text NOT NULL CHECK (aspect IN ('identity', 'organization_type')),
  -- The organization type that was checked. A person's result repeats nothing about them.
  claimed_value text,
  outcome text NOT NULL CHECK (outcome IN ('pending', 'verified', 'rejected', 'withdrawn')),
  case_reference text NOT NULL UNIQUE CHECK (case_reference ~ '^[A-Za-z0-9._:-]{4,120}$'),
  evidence_reference text NOT NULL CHECK (evidence_reference ~ '^[A-Za-z0-9._:-]{4,120}$'),
  decided_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES machine_identities(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((aspect = 'identity') = (person_id IS NOT NULL)),
  CHECK ((aspect = 'organization_type') = (organization_id IS NOT NULL)),
  CHECK ((claimed_value IS NOT NULL) = (organization_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS verification_results_person
  ON verification_results(person_id, decided_at DESC) WHERE person_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS verification_results_organization
  ON verification_results(organization_id, decided_at DESC) WHERE organization_id IS NOT NULL;

-- A result is never edited. A person's results go when their account is deleted; an organization's stay.
CREATE OR REPLACE FUNCTION guard_verification_result() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.person_id IS NOT NULL THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Verification results cannot be changed';
END;
$$;
DROP TRIGGER IF EXISTS verification_results_guard ON verification_results;
CREATE TRIGGER verification_results_guard BEFORE UPDATE OR DELETE ON verification_results
  FOR EACH ROW EXECUTE FUNCTION guard_verification_result();
DROP TRIGGER IF EXISTS verification_results_no_truncate ON verification_results;
CREATE TRIGGER verification_results_no_truncate BEFORE TRUNCATE ON verification_results
  FOR EACH STATEMENT EXECUTE FUNCTION guard_verification_result();

INSERT INTO schema_migrations(version) VALUES ('076_verification_results') ON CONFLICT (version) DO NOTHING;
