-- GUEST-001: an organization marks a member as a guest or a supplier, with a
-- sponsor and an end date. From that date the person's reasons in the
-- organization's installations stop counting, without any write; the access
-- check refuses them. Expand-only: one new table, its guard, triggers.
CREATE TABLE IF NOT EXISTS organization_external_participants (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  term_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('guest', 'supplier')),
  supplier_name text CHECK (supplier_name IS NULL OR length(supplier_name) BETWEEN 2 AND 100),
  sponsor_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  ends_at timestamptz NOT NULL,
  set_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('changed', 'made_member', 'term_ended')),
  CHECK ((kind = 'supplier') = (supplier_name IS NOT NULL)),
  CHECK (ends_at > set_at),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  FOREIGN KEY (term_id, organization_id) REFERENCES organization_membership_periods (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_external_participants_one_open
  ON organization_external_participants (term_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_external_participants_org
  ON organization_external_participants (organization_id, ends_at) WHERE ended_at IS NULL;

CREATE OR REPLACE FUNCTION guard_external_participant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason']) THEN
    RAISE EXCEPTION 'Guest and supplier history only ends once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_external_participants_guard ON organization_external_participants;
CREATE TRIGGER organization_external_participants_guard BEFORE UPDATE OR DELETE ON organization_external_participants
  FOR EACH ROW EXECUTE FUNCTION guard_external_participant();

CREATE OR REPLACE FUNCTION end_external_participant_for_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    UPDATE organization_external_participants SET ended_at = clock_timestamp(), end_reason = 'term_ended'
      WHERE term_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_membership_periods_end_participants ON organization_membership_periods;
CREATE TRIGGER organization_membership_periods_end_participants AFTER UPDATE ON organization_membership_periods
  FOR EACH ROW EXECUTE FUNCTION end_external_participant_for_period();

CREATE OR REPLACE FUNCTION record_external_participant_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE subject uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT person_id INTO subject FROM organization_membership_periods WHERE id = NEW.term_id;
  PERFORM append_authority_event('organization', NEW.organization_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'participant.started' ELSE 'participant.ended' END, subject,
    jsonb_build_object('termId', NEW.term_id, 'participantKind', NEW.kind, 'endsAt', NEW.ends_at));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS organization_external_participants_authority ON organization_external_participants;
CREATE TRIGGER organization_external_participants_authority AFTER INSERT OR UPDATE ON organization_external_participants
  FOR EACH ROW EXECUTE FUNCTION record_external_participant_authority();

INSERT INTO schema_migrations(version) VALUES ('052_external_participants') ON CONFLICT (version) DO NOTHING;
