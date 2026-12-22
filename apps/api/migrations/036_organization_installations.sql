-- INST-001 (audit EX08): a customer organization uses an organization's app
-- through a confirmed installation, and each person's time in an
-- organization is a membership period with its own ID. Expand-only: new
-- tables, functions and triggers; nothing earlier is altered.
--
-- Membership periods. organization_memberships keeps one current row per
-- organization and person (unchanged for the previous release), and 029
-- archives an ended row when it is reopened. A period gives every stay its
-- own ID: it opens when a membership becomes active (founding, invitation
-- or link acceptance, rejoin), closes when the person leaves or is removed,
-- and its revision advances on each role change without opening a new
-- period. A later rejoin always opens a new, distinct period. Triggers keep
-- it in step for every writer.
CREATE TABLE IF NOT EXISTS organization_membership_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  origin text NOT NULL CHECK (origin IN ('joined', 'existing')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text CHECK (end_reason IN ('left', 'removed')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_membership_periods_one_open
  ON organization_membership_periods (organization_id, person_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_membership_periods_person_idx
  ON organization_membership_periods (person_id, started_at);

CREATE OR REPLACE FUNCTION track_membership_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    INSERT INTO organization_membership_periods (organization_id, person_id, origin, started_at)
    VALUES (NEW.organization_id, NEW.person_id, 'joined', clock_timestamp());
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'active' AND NEW.status <> 'active' THEN
    UPDATE organization_membership_periods SET ended_at = clock_timestamp(), end_reason = NEW.status
    WHERE organization_id = NEW.organization_id AND person_id = NEW.person_id AND ended_at IS NULL;
  ELSIF TG_OP = 'UPDATE' AND NEW.status = 'active' AND NEW.role IS DISTINCT FROM OLD.role THEN
    UPDATE organization_membership_periods SET revision = revision + 1
    WHERE organization_id = NEW.organization_id AND person_id = NEW.person_id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_memberships_period ON organization_memberships;
CREATE TRIGGER organization_memberships_period AFTER INSERT OR UPDATE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION track_membership_period();

-- A closed period never reopens or changes; an open one only advances its
-- revision or closes once. Periods are never deleted.
CREATE OR REPLACE FUNCTION guard_membership_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.id <> OLD.id OR NEW.organization_id <> OLD.organization_id
     OR NEW.person_id <> OLD.person_id OR NEW.origin <> OLD.origin OR NEW.started_at <> OLD.started_at
     OR NEW.revision < OLD.revision THEN
    RAISE EXCEPTION 'Membership periods only advance or close (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_membership_periods_guard ON organization_membership_periods;
CREATE TRIGGER organization_membership_periods_guard BEFORE UPDATE OR DELETE ON organization_membership_periods
  FOR EACH ROW EXECUTE FUNCTION guard_membership_period();

-- Baseline: one open period for each active membership that has none. A
-- rerun finds them open and adds nothing; ended memberships get no open
-- period, so closed periods stay closed. The recorded join time is kept.
INSERT INTO organization_membership_periods (organization_id, person_id, origin, started_at)
SELECT m.organization_id, m.person_id, 'existing', m.joined_at FROM organization_memberships m
WHERE m.status = 'active' AND NOT EXISTS (SELECT 1 FROM organization_membership_periods p
  WHERE p.organization_id = m.organization_id AND p.person_id = m.person_id AND p.ended_at IS NULL);

-- Installations. The organization that owns an app (the publisher) offers
-- it to a customer organization; the customer's owners or administrators
-- confirm it with the reference of their workspace in the app, or decline.
-- Either side can end a confirmed installation. One current installation
-- per app and customer, and one per app and workspace reference.
CREATE TABLE IF NOT EXISTS organization_installations (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  publisher_organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('offered', 'confirmed', 'declined', 'withdrawn', 'expired', 'ended')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  offered_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  offered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  workspace_binding_ref text CHECK (workspace_binding_ref IS NULL OR workspace_binding_ref ~ '^[A-Za-z0-9._/-]{4,100}$'),
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  ended_at timestamptz,
  CHECK (expires_at > offered_at),
  CHECK ((state = 'confirmed') <= (workspace_binding_ref IS NOT NULL)),
  CHECK ((state IN ('confirmed', 'declined')) <= (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((state = 'ended') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_installations_one_current
  ON organization_installations (application_id, organization_id) WHERE state IN ('offered', 'confirmed');
CREATE UNIQUE INDEX IF NOT EXISTS organization_installations_one_workspace
  ON organization_installations (application_id, workspace_binding_ref) WHERE state = 'confirmed';
CREATE INDEX IF NOT EXISTS organization_installations_customer_idx
  ON organization_installations (organization_id, state);

-- The application, customer and publisher of an installation never change,
-- an ended, declined, withdrawn or expired installation stays so, and the
-- revision advances by one on each change. Installations are never deleted.
CREATE OR REPLACE FUNCTION guard_organization_installation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.application_id <> OLD.application_id OR NEW.organization_id <> OLD.organization_id
     OR NEW.publisher_organization_id <> OLD.publisher_organization_id OR OLD.state NOT IN ('offered', 'confirmed')
     OR NEW.revision <> OLD.revision + 1 OR (OLD.state = 'confirmed' AND NEW.state NOT IN ('confirmed', 'ended')) THEN
    RAISE EXCEPTION 'Installations only move forward (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_installations_guard ON organization_installations;
CREATE TRIGGER organization_installations_guard BEFORE UPDATE OR DELETE ON organization_installations
  FOR EACH ROW EXECUTE FUNCTION guard_organization_installation();

-- Each installation change is an authority event on the installation's own
-- stream (EVT-001), in the same transaction.
CREATE OR REPLACE FUNCTION record_installation_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.state IS DISTINCT FROM OLD.state THEN
    PERFORM append_authority_event('installation', NEW.id, 'installation.' || NEW.state, NULL,
      jsonb_build_object('applicationId', NEW.application_id, 'organizationId', NEW.organization_id));
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_installations_authority ON organization_installations;
CREATE TRIGGER organization_installations_authority AFTER INSERT OR UPDATE ON organization_installations
  FOR EACH ROW EXECUTE FUNCTION record_installation_authority();

-- Deliveries for installations: an enrolled app hears about its own
-- installations and about the customer organizations that confirmed it.
-- Added beside 034's recipients (which stay unchanged), never instead.
CREATE OR REPLACE FUNCTION add_installation_deliveries() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO authority_event_deliveries (event_id, application_id)
  SELECT NEW.id, r.application_id FROM authority_event_recipients r
  WHERE (NEW.scope_kind = 'installation' AND EXISTS (SELECT 1 FROM organization_installations i
           WHERE i.id = NEW.scope_id AND i.application_id = r.application_id))
     OR (NEW.scope_kind = 'organization' AND EXISTS (SELECT 1 FROM organization_installations i
           WHERE i.organization_id = NEW.scope_id AND i.application_id = r.application_id AND i.state = 'confirmed'))
  ON CONFLICT (event_id, application_id) DO NOTHING;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS authority_events_installation_deliveries ON authority_events;
CREATE TRIGGER authority_events_installation_deliveries AFTER INSERT ON authority_events
  FOR EACH ROW EXECUTE FUNCTION add_installation_deliveries();

INSERT INTO schema_migrations(version) VALUES ('036_organization_installations') ON CONFLICT (version) DO NOTHING;
