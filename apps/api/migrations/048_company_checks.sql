-- CNS-002 (rule 10 of PRV-001): what a company declares, and a reviewer checks,
-- before its apps may ask people for anything. Each declaration is a version
-- with the exact terms accepted; a decided one is never edited. Additive only.
CREATE TABLE IF NOT EXISTS company_checks (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version >= 1),
  legal_name text NOT NULL CHECK (length(legal_name) BETWEEN 2 AND 200),
  website text NOT NULL CHECK (length(website) BETWEEN 4 AND 253 AND website ~ '^[a-z0-9.-]+$'),
  privacy_notice_url text NOT NULL CHECK (length(privacy_notice_url) <= 500 AND privacy_notice_url LIKE 'https://%'),
  privacy_contact text NOT NULL CHECK (length(privacy_contact) BETWEEN 6 AND 254 AND privacy_contact LIKE '%@%'),
  terms_version text NOT NULL CHECK (terms_version ~ '^[0-9A-Za-z.-]{4,40}$'),
  terms_text text NOT NULL CHECK (length(terms_text) BETWEEN 1 AND 8000),
  submitted_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected')),
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_reference text CHECK (decision_reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  confirm_by timestamptz,
  UNIQUE (organization_id, version),
  CONSTRAINT company_checks_decision CHECK (num_nonnulls(decided_by, decided_at, decision_reference) IN (0, 3)
    AND ((status = 'requested') = (decided_by IS NULL)) AND (decided_by IS NULL OR decided_by <> submitted_by)
    AND ((status = 'approved') = (confirm_by IS NOT NULL)) AND (confirm_by IS NULL OR confirm_by > decided_at))
);
CREATE UNIQUE INDEX IF NOT EXISTS company_checks_one_open ON company_checks(organization_id) WHERE status = 'requested';
CREATE INDEX IF NOT EXISTS company_checks_queue ON company_checks(status, submitted_at);

CREATE OR REPLACE FUNCTION guard_company_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Company checks are never deleted'; END IF;
  IF OLD.status <> 'requested' THEN RAISE EXCEPTION 'A decided company check cannot change'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_reference', 'confirm_by'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_reference', 'confirm_by'])
    THEN RAISE EXCEPTION 'A company check cannot be edited; send a new one'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS company_checks_guard ON company_checks;
CREATE TRIGGER company_checks_guard BEFORE UPDATE OR DELETE ON company_checks
  FOR EACH ROW EXECUTE FUNCTION guard_company_check();
DROP TRIGGER IF EXISTS company_checks_no_truncate ON company_checks;
CREATE TRIGGER company_checks_no_truncate BEFORE TRUNCATE ON company_checks
  FOR EACH STATEMENT EXECUTE FUNCTION guard_company_check();

INSERT INTO schema_migrations(version) VALUES ('048_company_checks') ON CONFLICT (version) DO NOTHING;
