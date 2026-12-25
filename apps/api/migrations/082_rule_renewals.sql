-- RENEW-001: access that a job rule (JOB-001) or a unit rule (UNIT-002) gives
-- lasts the rule's days. A rule can now renew it by itself while the person
-- still matches the rule, and its managers can renew it by hand before it
-- ends. A renewal ends the current reason and starts an identical one with a
-- later end; this table records which replaced which, and who renewed it
-- (empty: the rule renewed it by itself). Expand-only: one column on each
-- rule table, one new table and its guard.
ALTER TABLE organization_job_rules ADD COLUMN IF NOT EXISTS renews boolean NOT NULL DEFAULT false;
ALTER TABLE organization_unit_app_rules ADD COLUMN IF NOT EXISTS renews boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS organization_rule_renewals (
  id uuid PRIMARY KEY,
  rule_kind text NOT NULL CHECK (rule_kind IN ('job', 'unit')),
  rule_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  previous_assignment_id uuid NOT NULL REFERENCES organization_assignments(id) ON DELETE RESTRICT,
  assignment_id uuid NOT NULL REFERENCES organization_assignments(id) ON DELETE RESTRICT,
  renewed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  renewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_assignment_id <> assignment_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_rule_renewals_previous ON organization_rule_renewals (previous_assignment_id);
CREATE UNIQUE INDEX IF NOT EXISTS organization_rule_renewals_next ON organization_rule_renewals (assignment_id);
CREATE INDEX IF NOT EXISTS organization_rule_renewals_rule ON organization_rule_renewals (rule_kind, rule_id, renewed_at);

-- Renewals are history: never changed, never deleted.
CREATE OR REPLACE FUNCTION guard_rule_renewals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Rule renewals are kept as they are' USING ERRCODE = '55000';
END;
$$;
DROP TRIGGER IF EXISTS organization_rule_renewals_guard ON organization_rule_renewals;
CREATE TRIGGER organization_rule_renewals_guard BEFORE UPDATE OR DELETE ON organization_rule_renewals
  FOR EACH ROW EXECUTE FUNCTION guard_rule_renewals();

INSERT INTO schema_migrations(version) VALUES ('082_rule_renewals') ON CONFLICT (version) DO NOTHING;
