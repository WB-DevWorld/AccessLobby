-- ASSIGN-001 (audit EX09): within a confirmed installation, a customer's
-- owners and administrators give a person's current membership period
-- reasons to use a capability of the app. A reason is direct, or comes from
-- the person's membership of a local group; each has its own start, expiry
-- and end, so removing one never removes another. Groups are explicit lists
-- of membership periods with no nesting and are never inferred from roles.
-- Expand-only: new tables, indexes, functions and triggers.
CREATE TABLE IF NOT EXISTS organization_capabilities (
  capability text PRIMARY KEY CHECK (capability ~ '^[a-z]+(\.[a-z]+)?$'),
  added_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- The bounded pilot catalogue. Adding one is a reviewed migration.
INSERT INTO organization_capabilities (capability)
VALUES ('finance'), ('sales.read'), ('project.read'), ('studio.read'), ('studio.write'), ('studio.publish')
ON CONFLICT (capability) DO NOTHING;

-- Composite keys so a reason can never cross from one customer to another.
CREATE UNIQUE INDEX IF NOT EXISTS organization_membership_periods_id_organization
  ON organization_membership_periods (id, organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS organization_installations_id_organization
  ON organization_installations (id, organization_id);

CREATE TABLE IF NOT EXISTS assignment_groups (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 2 AND 70),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS assignment_groups_id_installation ON assignment_groups (id, installation_id);
CREATE UNIQUE INDEX IF NOT EXISTS assignment_groups_label ON assignment_groups (installation_id, lower(label));

-- One row per stay in a group: its own ID is the source interval of the
-- group reasons given while it lasts.
CREATE TABLE IF NOT EXISTS assignment_group_members (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  term_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  added_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('removed', 'term_ended', 'installation_ended')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (group_id, installation_id) REFERENCES assignment_groups (id, installation_id) ON DELETE RESTRICT,
  FOREIGN KEY (term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS assignment_group_members_one_open
  ON assignment_group_members (group_id, term_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS assignment_group_members_source
  ON assignment_group_members (id, term_id, installation_id);

CREATE TABLE IF NOT EXISTS organization_assignments (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  term_id uuid NOT NULL,
  capability text NOT NULL REFERENCES organization_capabilities(capability) ON DELETE RESTRICT,
  source_kind text NOT NULL CHECK (source_kind IN ('direct', 'group')),
  group_member_id uuid,
  starts_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('ended', 'term_ended', 'group_membership_ended', 'installation_ended')),
  CHECK ((source_kind = 'group') = (group_member_id IS NOT NULL)),
  CHECK (expires_at > starts_at),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (group_member_id, term_id, installation_id) REFERENCES assignment_group_members (id, term_id, installation_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_assignments_one_direct
  ON organization_assignments (installation_id, term_id, capability) WHERE source_kind = 'direct' AND ended_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS organization_assignments_one_group_interval
  ON organization_assignments (installation_id, term_id, capability, group_member_id) WHERE source_kind = 'group' AND ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_assignments_term_idx
  ON organization_assignments (term_id, capability) WHERE ended_at IS NULL;

-- Rows only end, once; nothing is ever deleted or rewritten.
CREATE OR REPLACE FUNCTION guard_assignment_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason']) THEN
    RAISE EXCEPTION 'Assignment history only ends once (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS assignment_group_members_guard ON assignment_group_members;
CREATE TRIGGER assignment_group_members_guard BEFORE UPDATE OR DELETE ON assignment_group_members
  FOR EACH ROW EXECUTE FUNCTION guard_assignment_history();
DROP TRIGGER IF EXISTS organization_assignments_guard ON organization_assignments;
CREATE TRIGGER organization_assignments_guard BEFORE UPDATE OR DELETE ON organization_assignments
  FOR EACH ROW EXECUTE FUNCTION guard_assignment_history();

-- Cascades, for every writer: a closed membership period ends its group
-- stays and reasons; a group stay that ends takes its group reasons with
-- it; an ended installation ends everything inside it.
CREATE OR REPLACE FUNCTION end_assignments_for_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    UPDATE assignment_group_members SET ended_at = clock_timestamp(), end_reason = 'term_ended'
    WHERE term_id = NEW.id AND ended_at IS NULL;
    UPDATE organization_assignments SET ended_at = clock_timestamp(), end_reason = 'term_ended'
    WHERE term_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_membership_periods_end_assignments ON organization_membership_periods;
CREATE TRIGGER organization_membership_periods_end_assignments AFTER UPDATE ON organization_membership_periods
  FOR EACH ROW EXECUTE FUNCTION end_assignments_for_period();

CREATE OR REPLACE FUNCTION end_assignments_for_group_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    UPDATE organization_assignments SET ended_at = clock_timestamp(), ended_by = NEW.ended_by, end_reason = 'group_membership_ended'
    WHERE group_member_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS assignment_group_members_end_assignments ON assignment_group_members;
CREATE TRIGGER assignment_group_members_end_assignments AFTER UPDATE ON assignment_group_members
  FOR EACH ROW EXECUTE FUNCTION end_assignments_for_group_member();

CREATE OR REPLACE FUNCTION end_assignments_for_installation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'confirmed' AND NEW.state <> 'confirmed' THEN
    UPDATE assignment_group_members SET ended_at = clock_timestamp(), ended_by = NEW.ended_by, end_reason = 'installation_ended'
    WHERE installation_id = NEW.id AND ended_at IS NULL;
    UPDATE organization_assignments SET ended_at = clock_timestamp(), ended_by = NEW.ended_by, end_reason = 'installation_ended'
    WHERE installation_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_installations_end_assignments ON organization_installations;
CREATE TRIGGER organization_installations_end_assignments AFTER UPDATE ON organization_installations
  FOR EACH ROW EXECUTE FUNCTION end_assignments_for_installation();

-- Every reason and group stay that starts or ends is an event on the
-- installation's stream (EVT-001), naming the person whose period it is.
CREATE OR REPLACE FUNCTION record_assignment_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE subject uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT person_id INTO subject FROM organization_membership_periods WHERE id = NEW.term_id;
  IF TG_TABLE_NAME = 'organization_assignments' THEN
    PERFORM append_authority_event('installation', NEW.installation_id,
      CASE WHEN TG_OP = 'INSERT' THEN 'assignment.added' ELSE 'assignment.ended' END, subject,
      jsonb_build_object('assignmentId', NEW.id, 'termId', NEW.term_id, 'capability', NEW.capability, 'sourceKind', NEW.source_kind));
  ELSE
    PERFORM append_authority_event('installation', NEW.installation_id,
      CASE WHEN TG_OP = 'INSERT' THEN 'group_member.added' ELSE 'group_member.ended' END, subject,
      jsonb_build_object('groupId', NEW.group_id, 'termId', NEW.term_id));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_assignments_authority ON organization_assignments;
CREATE TRIGGER organization_assignments_authority AFTER INSERT OR UPDATE ON organization_assignments
  FOR EACH ROW EXECUTE FUNCTION record_assignment_authority();
DROP TRIGGER IF EXISTS assignment_group_members_authority ON assignment_group_members;
CREATE TRIGGER assignment_group_members_authority AFTER INSERT OR UPDATE ON assignment_group_members
  FOR EACH ROW EXECUTE FUNCTION record_assignment_authority();

INSERT INTO schema_migrations(version) VALUES ('037_organization_assignments') ON CONFLICT (version) DO NOTHING;
