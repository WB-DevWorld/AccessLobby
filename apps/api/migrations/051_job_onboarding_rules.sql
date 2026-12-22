-- JOB-001: an organization records each member's job, and an installation's
-- administrators set onboarding rules by job: "everyone whose job is Sales
-- joins the Sales group and gets sales.read for 365 days". Rules act through
-- ordinary group stays and reasons (ASSIGN-001), recorded as the rule's
-- effects so that a job change or a retired rule ends exactly what the rule
-- added. Expand-only: new tables, guards and triggers.
CREATE TABLE IF NOT EXISTS organization_member_jobs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  term_id uuid NOT NULL,
  job text NOT NULL CHECK (length(job) BETWEEN 2 AND 60),
  job_key text NOT NULL CHECK (job_key = lower(job_key) AND length(job_key) BETWEEN 2 AND 60),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  set_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('changed', 'cleared', 'term_ended')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_member_jobs_one_open ON organization_member_jobs (term_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_member_jobs_key ON organization_member_jobs (organization_id, job_key) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS organization_job_rules (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  job_key text NOT NULL CHECK (job_key = lower(job_key) AND length(job_key) BETWEEN 2 AND 60),
  group_id uuid NOT NULL,
  capabilities text[] NOT NULL CHECK (cardinality(capabilities) BETWEEN 1 AND 6),
  days integer NOT NULL CHECK (days BETWEEN 1 AND 400),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('retired', 'installation_ended')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (group_id, installation_id) REFERENCES assignment_groups (id, installation_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_job_rules_one_open
  ON organization_job_rules (installation_id, job_key, group_id) WHERE ended_at IS NULL;

-- What each rule added for each period: a group stay it opened, or a reason.
CREATE TABLE IF NOT EXISTS organization_job_rule_effects (
  rule_id uuid NOT NULL REFERENCES organization_job_rules(id) ON DELETE RESTRICT,
  term_id uuid NOT NULL,
  group_member_id uuid REFERENCES assignment_group_members(id) ON DELETE RESTRICT,
  assignment_id uuid REFERENCES organization_assignments(id) ON DELETE RESTRICT,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((group_member_id IS NULL) <> (assignment_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_job_rule_effects_stay ON organization_job_rule_effects (group_member_id) WHERE group_member_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS organization_job_rule_effects_reason ON organization_job_rule_effects (assignment_id) WHERE assignment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS organization_job_rule_effects_term ON organization_job_rule_effects (term_id, rule_id);

-- Jobs and rules only end, once; effects are never changed; nothing is deleted.
CREATE OR REPLACE FUNCTION guard_job_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_TABLE_NAME = 'organization_job_rule_effects' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason']) THEN
    RAISE EXCEPTION 'Job history only ends once (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_member_jobs_guard ON organization_member_jobs;
CREATE TRIGGER organization_member_jobs_guard BEFORE UPDATE OR DELETE ON organization_member_jobs
  FOR EACH ROW EXECUTE FUNCTION guard_job_history();
DROP TRIGGER IF EXISTS organization_job_rules_guard ON organization_job_rules;
CREATE TRIGGER organization_job_rules_guard BEFORE UPDATE OR DELETE ON organization_job_rules
  FOR EACH ROW EXECUTE FUNCTION guard_job_history();
DROP TRIGGER IF EXISTS organization_job_rule_effects_guard ON organization_job_rule_effects;
CREATE TRIGGER organization_job_rule_effects_guard BEFORE UPDATE OR DELETE ON organization_job_rule_effects
  FOR EACH ROW EXECUTE FUNCTION guard_job_history();

-- A closed membership period ends its job; an ended installation retires its rules.
CREATE OR REPLACE FUNCTION end_jobs_for_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    UPDATE organization_member_jobs SET ended_at = clock_timestamp(), end_reason = 'term_ended'
      WHERE term_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_membership_periods_end_jobs ON organization_membership_periods;
CREATE TRIGGER organization_membership_periods_end_jobs AFTER UPDATE ON organization_membership_periods
  FOR EACH ROW EXECUTE FUNCTION end_jobs_for_period();
CREATE OR REPLACE FUNCTION end_job_rules_for_installation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'confirmed' AND NEW.state <> 'confirmed' THEN
    UPDATE organization_job_rules SET ended_at = clock_timestamp(), end_reason = 'installation_ended'
      WHERE installation_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_installations_end_job_rules ON organization_installations;
CREATE TRIGGER organization_installations_end_job_rules AFTER UPDATE ON organization_installations
  FOR EACH ROW EXECUTE FUNCTION end_job_rules_for_installation();

CREATE OR REPLACE FUNCTION record_job_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE subject uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'organization_member_jobs' THEN
    SELECT person_id INTO subject FROM organization_membership_periods WHERE id = NEW.term_id;
    PERFORM append_authority_event('organization', NEW.organization_id,
      CASE WHEN TG_OP = 'INSERT' THEN 'member_job.started' ELSE 'member_job.ended' END, subject,
      jsonb_build_object('termId', NEW.term_id, 'job', NEW.job_key));
  ELSE
    PERFORM append_authority_event('installation', NEW.installation_id,
      CASE WHEN TG_OP = 'INSERT' THEN 'job_rule.added' ELSE 'job_rule.ended' END, NULL,
      jsonb_build_object('ruleId', NEW.id, 'job', NEW.job_key, 'groupId', NEW.group_id));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_member_jobs_authority ON organization_member_jobs;
CREATE TRIGGER organization_member_jobs_authority AFTER INSERT OR UPDATE ON organization_member_jobs
  FOR EACH ROW EXECUTE FUNCTION record_job_authority();
DROP TRIGGER IF EXISTS organization_job_rules_authority ON organization_job_rules;
CREATE TRIGGER organization_job_rules_authority AFTER INSERT OR UPDATE ON organization_job_rules
  FOR EACH ROW EXECUTE FUNCTION record_job_authority();

INSERT INTO schema_migrations(version) VALUES ('051_job_onboarding_rules') ON CONFLICT (version) DO NOTHING;
