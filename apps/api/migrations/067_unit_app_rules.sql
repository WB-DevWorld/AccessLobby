-- UNIT-002: an organization gives one of its installed apps to a whole
-- branch, department or team: "everyone in Kumasi Sales gets sales.read for
-- 90 days". A rule owns one group of that installation (ASSIGN-001), which
-- holds exactly the people the rule covers, so ending a group stay ends
-- exactly what the rule gave and nothing else. The database keeps the group in
-- step with the unit for every writer, including the previous API release.
-- Only people directly in the unit are covered, not units inside it.
-- Expand-only: one new table, its guard and triggers.
CREATE TABLE IF NOT EXISTS organization_unit_app_rules (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  group_id uuid NOT NULL,
  capabilities text[] NOT NULL CHECK (cardinality(capabilities) BETWEEN 1 AND 6),
  days integer NOT NULL CHECK (days BETWEEN 1 AND 400),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('retired', 'unit_closed', 'installation_ended')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (unit_id, organization_id) REFERENCES organization_units (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (group_id, installation_id) REFERENCES assignment_groups (id, installation_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_unit_app_rules_one_open
  ON organization_unit_app_rules (installation_id, unit_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_unit_app_rules_unit_idx ON organization_unit_app_rules (unit_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_unit_app_rules_group_idx ON organization_unit_app_rules (group_id);

-- A rule only ends, once; nothing is deleted or rewritten.
CREATE OR REPLACE FUNCTION guard_unit_app_rule_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason']) THEN
    RAISE EXCEPTION 'Unit app rules only end once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_unit_app_rules_guard ON organization_unit_app_rules;
CREATE TRIGGER organization_unit_app_rules_guard BEFORE UPDATE OR DELETE ON organization_unit_app_rules
  FOR EACH ROW EXECUTE FUNCTION guard_unit_app_rule_history();

-- One person's group stay and reasons under one rule. Reasons last the rule's
-- days from now. Someone without an open membership period gets nothing.
CREATE OR REPLACE FUNCTION apply_unit_app_rule(p_rule_id uuid, p_person_id uuid, p_actor uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  rule organization_unit_app_rules;
  term uuid;
  stay uuid;
BEGIN
  SELECT * INTO rule FROM organization_unit_app_rules WHERE id = p_rule_id AND ended_at IS NULL;
  SELECT id INTO term FROM organization_membership_periods
    WHERE organization_id = rule.organization_id AND person_id = p_person_id AND ended_at IS NULL;
  IF rule.id IS NULL OR term IS NULL THEN RETURN; END IF;
  INSERT INTO assignment_group_members (id, group_id, installation_id, organization_id, term_id, added_by)
    VALUES (gen_random_uuid(), rule.group_id, rule.installation_id, rule.organization_id, term, p_actor)
    ON CONFLICT (group_id, term_id) WHERE ended_at IS NULL DO NOTHING RETURNING id INTO stay;
  IF stay IS NULL THEN RETURN; END IF;
  INSERT INTO organization_assignments (id, installation_id, organization_id, term_id, capability, source_kind, group_member_id, expires_at, created_by)
    SELECT gen_random_uuid(), rule.installation_id, rule.organization_id, term, c, 'group', stay,
      clock_timestamp() + make_interval(days => rule.days), p_actor
    FROM unnest(rule.capabilities) c ORDER BY c;
  UPDATE assignment_groups SET revision = revision + 1 WHERE id = rule.group_id;
END;
$$;

-- A new rule covers everyone already in the unit. An ended rule empties its
-- group, and the group's own trigger (037) ends the reasons that hung on it.
CREATE OR REPLACE FUNCTION follow_unit_app_rule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM apply_unit_app_rule(NEW.id, m.person_id, NEW.created_by) FROM organization_unit_members m
      WHERE m.unit_id = NEW.unit_id AND m.ended_at IS NULL ORDER BY m.person_id;
  ELSE
    UPDATE assignment_group_members SET ended_at = clock_timestamp(), ended_by = NEW.ended_by,
        end_reason = CASE WHEN NEW.end_reason = 'installation_ended' THEN 'installation_ended' ELSE 'removed' END
      WHERE group_id = NEW.group_id AND ended_at IS NULL;
    UPDATE assignment_groups SET revision = revision + 1 WHERE id = NEW.group_id;
  END IF;
  PERFORM append_authority_event('installation', NEW.installation_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'unit_rule.added' ELSE 'unit_rule.ended' END, NULL,
    jsonb_build_object('ruleId', NEW.id, 'unitId', NEW.unit_id, 'groupId', NEW.group_id));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_unit_app_rules_follow ON organization_unit_app_rules;
CREATE TRIGGER organization_unit_app_rules_follow AFTER INSERT OR UPDATE ON organization_unit_app_rules
  FOR EACH ROW EXECUTE FUNCTION follow_unit_app_rule();

-- Joining a unit applies its open rules, in one order; leaving it, for any
-- reason, ends that person's stay in each rule's group.
CREATE OR REPLACE FUNCTION follow_unit_stay() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM apply_unit_app_rule(r.id, NEW.person_id, NEW.added_by) FROM (
      SELECT id FROM organization_unit_app_rules WHERE unit_id = NEW.unit_id AND ended_at IS NULL ORDER BY installation_id) r;
  ELSIF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    UPDATE assignment_group_members g SET ended_at = clock_timestamp(), ended_by = NEW.ended_by, end_reason = 'removed'
      FROM organization_unit_app_rules r, organization_membership_periods p
      WHERE r.unit_id = NEW.unit_id AND r.ended_at IS NULL AND g.group_id = r.group_id AND g.ended_at IS NULL
        AND p.id = g.term_id AND p.person_id = NEW.person_id;
    UPDATE assignment_groups SET revision = revision + 1
      WHERE id IN (SELECT group_id FROM organization_unit_app_rules WHERE unit_id = NEW.unit_id AND ended_at IS NULL);
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_unit_members_follow_rules ON organization_unit_members;
CREATE TRIGGER organization_unit_members_follow_rules AFTER INSERT OR UPDATE ON organization_unit_members
  FOR EACH ROW EXECUTE FUNCTION follow_unit_stay();

-- A closed unit and an ended installation end their rules.
CREATE OR REPLACE FUNCTION end_unit_app_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'organization_units' THEN
    IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL THEN
      UPDATE organization_unit_app_rules SET ended_at = clock_timestamp(), ended_by = NEW.closed_by, end_reason = 'unit_closed'
        WHERE unit_id = NEW.id AND ended_at IS NULL;
    END IF;
  ELSIF OLD.state = 'confirmed' AND NEW.state <> 'confirmed' THEN
    UPDATE organization_unit_app_rules SET ended_at = clock_timestamp(), ended_by = NEW.ended_by, end_reason = 'installation_ended'
      WHERE installation_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_units_end_app_rules ON organization_units;
CREATE TRIGGER organization_units_end_app_rules AFTER UPDATE ON organization_units
  FOR EACH ROW EXECUTE FUNCTION end_unit_app_rules();
DROP TRIGGER IF EXISTS organization_installations_end_unit_rules ON organization_installations;
CREATE TRIGGER organization_installations_end_unit_rules AFTER UPDATE ON organization_installations
  FOR EACH ROW EXECUTE FUNCTION end_unit_app_rules();

INSERT INTO schema_migrations(version) VALUES ('067_unit_app_rules') ON CONFLICT (version) DO NOTHING;
