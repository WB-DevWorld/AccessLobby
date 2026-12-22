-- DLG-001: a member hands one capability they hold in an installation to a
-- colleague in the same organization for a short time, such as holiday
-- cover. It counts only while the giver still holds the capability through a
-- direct or group reason; it is never passed on again. Expand-only: one new
-- table, its guard, cascades and an event trigger.
CREATE TABLE IF NOT EXISTS organization_delegations (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  delegator_term_id uuid NOT NULL,
  delegate_term_id uuid NOT NULL,
  capability text NOT NULL REFERENCES organization_capabilities(capability) ON DELETE RESTRICT,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('withdrawn', 'ended_by_administrator', 'term_ended', 'installation_ended')),
  CHECK (delegator_term_id <> delegate_term_id),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '30 days'),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (delegator_term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (delegate_term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS organization_delegations_delegate
  ON organization_delegations (installation_id, delegate_term_id, capability) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_delegations_delegator
  ON organization_delegations (delegator_term_id) WHERE ended_at IS NULL;

CREATE OR REPLACE FUNCTION guard_delegation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason']) THEN
    RAISE EXCEPTION 'A delegation only ends once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_delegations_guard ON organization_delegations;
CREATE TRIGGER organization_delegations_guard BEFORE UPDATE OR DELETE ON organization_delegations
  FOR EACH ROW EXECUTE FUNCTION guard_delegation();

CREATE OR REPLACE FUNCTION end_delegations_for_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    UPDATE organization_delegations SET ended_at = clock_timestamp(), end_reason = 'term_ended'
      WHERE (delegator_term_id = NEW.id OR delegate_term_id = NEW.id) AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_membership_periods_end_delegations ON organization_membership_periods;
CREATE TRIGGER organization_membership_periods_end_delegations AFTER UPDATE ON organization_membership_periods
  FOR EACH ROW EXECUTE FUNCTION end_delegations_for_period();
CREATE OR REPLACE FUNCTION end_delegations_for_installation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'confirmed' AND NEW.state <> 'confirmed' THEN
    UPDATE organization_delegations SET ended_at = clock_timestamp(), end_reason = 'installation_ended'
      WHERE installation_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_installations_end_delegations ON organization_installations;
CREATE TRIGGER organization_installations_end_delegations AFTER UPDATE ON organization_installations
  FOR EACH ROW EXECUTE FUNCTION end_delegations_for_installation();

CREATE OR REPLACE FUNCTION record_delegation_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE subject uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT person_id INTO subject FROM organization_membership_periods WHERE id = NEW.delegate_term_id;
  PERFORM append_authority_event('installation', NEW.installation_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'delegation.added' ELSE 'delegation.ended' END, subject,
    jsonb_build_object('delegationId', NEW.id, 'delegatorTermId', NEW.delegator_term_id, 'delegateTermId', NEW.delegate_term_id,
      'capability', NEW.capability, 'startsAt', NEW.starts_at, 'endsAt', NEW.ends_at));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_delegations_authority ON organization_delegations;
CREATE TRIGGER organization_delegations_authority AFTER INSERT OR UPDATE ON organization_delegations
  FOR EACH ROW EXECUTE FUNCTION record_delegation_authority();

INSERT INTO schema_migrations(version) VALUES ('053_delegations') ON CONFLICT (version) DO NOTHING;
