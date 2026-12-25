-- CNS-007 (rules 8 and 9 of PRV-001). A company also states what it deleted when
-- a member left the organization or a guest's end date passed, and a decision
-- about sharing is removed 3 years after it ended. Additive: one new table; the
-- triggers that refused every deletion now refuse all but records that are due.
CREATE TABLE IF NOT EXISTS member_stop_deletions (
  person_id uuid NOT NULL,
  application_id uuid NOT NULL,
  purpose_code text NOT NULL,
  -- The member's permission.
  version integer NOT NULL,
  -- What ended: the membership period (036) or the guest or supplier record (052).
  stay_id uuid NOT NULL,
  -- The outside company.
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  confirmed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, application_id, purpose_code, version, stay_id),
  FOREIGN KEY (person_id, application_id, purpose_code, version)
    REFERENCES sharing_decisions(person_id, application_id, purpose_code, version) ON DELETE RESTRICT
);
DROP TRIGGER IF EXISTS member_stop_deletions_no_truncate ON member_stop_deletions;
CREATE TRIGGER member_stop_deletions_no_truncate BEFORE TRUNCATE ON member_stop_deletions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_sharing_record_changes();

-- When a person's decision ended, whichever came first: replaced by a later one, run
-- out, or its account deleted. A no ends the moment it is given. NULL while it stands.
CREATE OR REPLACE FUNCTION sharing_decision_ended_at(p_person uuid, p_application uuid, p_purpose text, p_version integer)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN d.choice <> 'allowed' THEN d.decided_at ELSE least(d.ask_again_at,
    (SELECT min(n.decided_at) FROM sharing_decisions n WHERE n.person_id = d.person_id AND n.application_id = d.application_id
      AND n.purpose_code = d.purpose_code AND n.version > d.version),
    (SELECT min(q.closed_at) FROM account_deletion_requests q WHERE q.person_id = d.person_id AND q.status = 'completed')) END
  FROM sharing_decisions d WHERE d.person_id = p_person AND d.application_id = p_application AND d.purpose_code = p_purpose AND d.version = p_version
$$;

CREATE OR REPLACE FUNCTION guard_ended_sharing_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ended timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    ended := sharing_decision_ended_at(OLD.person_id, OLD.application_id, OLD.purpose_code, OLD.version);
    -- An earlier yes must go first, or it would read as standing again.
    IF ended <= clock_timestamp() - interval '3 years' AND NOT EXISTS (SELECT 1 FROM sharing_decisions b WHERE b.person_id = OLD.person_id
        AND b.application_id = OLD.application_id AND b.purpose_code = OLD.purpose_code AND b.version < OLD.version) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'Sharing records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS sharing_decisions_append_only ON sharing_decisions;
CREATE TRIGGER sharing_decisions_append_only BEFORE UPDATE OR DELETE ON sharing_decisions
  FOR EACH ROW EXECUTE FUNCTION guard_ended_sharing_decision();

-- A company's statement goes with the decision it is about.
CREATE OR REPLACE FUNCTION guard_ended_sharing_statement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND sharing_decision_ended_at(OLD.person_id, OLD.application_id, OLD.purpose_code, OLD.version)
    <= clock_timestamp() - interval '3 years' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Sharing records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS sharing_deletions_append_only ON sharing_deletions;
CREATE TRIGGER sharing_deletions_append_only BEFORE UPDATE OR DELETE ON sharing_deletions
  FOR EACH ROW EXECUTE FUNCTION guard_ended_sharing_statement();
DROP TRIGGER IF EXISTS organization_stop_deletions_append_only ON organization_stop_deletions;
CREATE TRIGGER organization_stop_deletions_append_only BEFORE UPDATE OR DELETE ON organization_stop_deletions
  FOR EACH ROW EXECUTE FUNCTION guard_ended_sharing_statement();
DROP TRIGGER IF EXISTS member_stop_deletions_append_only ON member_stop_deletions;
CREATE TRIGGER member_stop_deletions_append_only BEFORE UPDATE OR DELETE ON member_stop_deletions
  FOR EACH ROW EXECUTE FUNCTION guard_ended_sharing_statement();

-- The same for an organization's answer: replaced, itself a no, or its installation ended.
CREATE OR REPLACE FUNCTION organization_answer_ended_at(p_organization uuid, p_application uuid, p_purpose text, p_version integer)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN d.choice <> 'allowed' THEN d.decided_at ELSE least(
    (SELECT min(n.decided_at) FROM organization_sharing_decisions n WHERE n.organization_id = d.organization_id AND n.application_id = d.application_id
      AND n.purpose_code = d.purpose_code AND n.version > d.version),
    (SELECT i.ended_at FROM organization_installations i WHERE i.id = d.installation_id)) END
  FROM organization_sharing_decisions d WHERE d.organization_id = p_organization AND d.application_id = p_application AND d.purpose_code = p_purpose AND d.version = p_version
$$;
CREATE OR REPLACE FUNCTION guard_ended_organization_answer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND organization_answer_ended_at(OLD.organization_id, OLD.application_id, OLD.purpose_code, OLD.version) <= clock_timestamp() - interval '3 years'
    AND NOT EXISTS (SELECT 1 FROM organization_sharing_decisions b WHERE b.organization_id = OLD.organization_id
      AND b.application_id = OLD.application_id AND b.purpose_code = OLD.purpose_code AND b.version < OLD.version) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Sharing records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS organization_sharing_decisions_append_only ON organization_sharing_decisions;
CREATE TRIGGER organization_sharing_decisions_append_only BEFORE UPDATE OR DELETE ON organization_sharing_decisions
  FOR EACH ROW EXECUTE FUNCTION guard_ended_organization_answer();

-- Removes what is due, oldest first, at most p_limit answers of people and as many
-- of organizations. The API's own role still may not delete from these tables:
-- this runs as their owner, takes no table or date from the caller, and the
-- triggers above check every row again.
CREATE OR REPLACE FUNCTION remove_ended_sharing_records(p_limit integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE r record; removed integer := 0;
BEGIN
  FOR r IN SELECT d.person_id, d.application_id, d.purpose_code, d.version FROM sharing_decisions d
    WHERE d.decided_at <= clock_timestamp() - interval '3 years'
      AND sharing_decision_ended_at(d.person_id, d.application_id, d.purpose_code, d.version) <= clock_timestamp() - interval '3 years'
    ORDER BY d.person_id, d.application_id, d.purpose_code, d.version LIMIT least(greatest(p_limit, 0), 1000) LOOP
    DELETE FROM sharing_deletions x WHERE (x.person_id, x.application_id, x.purpose_code, x.version) = (r.person_id, r.application_id, r.purpose_code, r.version);
    DELETE FROM organization_stop_deletions x WHERE (x.person_id, x.application_id, x.purpose_code, x.version) = (r.person_id, r.application_id, r.purpose_code, r.version);
    DELETE FROM member_stop_deletions x WHERE (x.person_id, x.application_id, x.purpose_code, x.version) = (r.person_id, r.application_id, r.purpose_code, r.version);
    DELETE FROM sharing_decisions x WHERE (x.person_id, x.application_id, x.purpose_code, x.version) = (r.person_id, r.application_id, r.purpose_code, r.version);
    -- When it was last used says something about the person too.
    DELETE FROM sharing_uses u WHERE (u.person_id, u.application_id, u.purpose_code) = (r.person_id, r.application_id, r.purpose_code)
      AND NOT EXISTS (SELECT 1 FROM sharing_decisions x WHERE (x.person_id, x.application_id, x.purpose_code) = (r.person_id, r.application_id, r.purpose_code));
    removed := removed + 1;
  END LOOP;
  FOR r IN SELECT d.organization_id, d.application_id, d.purpose_code, d.version FROM organization_sharing_decisions d
    WHERE d.decided_at <= clock_timestamp() - interval '3 years'
      AND organization_answer_ended_at(d.organization_id, d.application_id, d.purpose_code, d.version) <= clock_timestamp() - interval '3 years'
      -- A statement about a member who still has a newer record keeps this answer, and the ones after it, a little longer.
      AND NOT EXISTS (SELECT 1 FROM organization_stop_deletions x WHERE x.shared_organization_id = d.organization_id AND x.application_id = d.application_id
        AND x.purpose_code = d.purpose_code AND x.organization_answer <= d.version)
    ORDER BY d.organization_id, d.application_id, d.purpose_code, d.version LIMIT least(greatest(p_limit, 0), 1000) LOOP
    DELETE FROM organization_sharing_decisions x WHERE (x.organization_id, x.application_id, x.purpose_code, x.version) = (r.organization_id, r.application_id, r.purpose_code, r.version);
    removed := removed + 1;
  END LOOP;
  RETURN removed;
END;
$$;
-- Names inside resolve only in this schema, never in a caller's temporary one.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION remove_ended_sharing_records(integer) SET search_path = %I, pg_temp', current_schema());
END $$;
CREATE INDEX IF NOT EXISTS sharing_decisions_decided ON sharing_decisions(decided_at);
CREATE INDEX IF NOT EXISTS organization_sharing_decisions_decided ON organization_sharing_decisions(decided_at);

INSERT INTO schema_migrations(version) VALUES ('080_ended_sharing_records') ON CONFLICT (version) DO NOTHING;
