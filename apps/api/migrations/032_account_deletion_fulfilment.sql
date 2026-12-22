-- DAT-002 (audit EX04): record that the sign-in account was actually removed,
-- separately from the DAT-001 decision. Expand-only: earlier tables,
-- constraints, functions and triggers are unchanged, so the previous release
-- runs on this schema and its completions are captured by the trigger too.
--
-- A completed request gets one fulfilment row and one binding per sign-in
-- link (issuer + subject) the person had at that moment, written in the same
-- transaction as the completion. An operator confirms each binding with the
-- reference of the private removal; the fulfilment is verified only when every
-- binding is confirmed and the person has no link outside them. Requests
-- completed before this migration are 'legacy_unknown' until an operator
-- captures their links and confirms them.
CREATE TABLE IF NOT EXISTS account_deletion_fulfilments (
  request_id uuid PRIMARY KEY REFERENCES account_deletion_requests(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('iam_pending', 'review_required', 'verified', 'legacy_unknown')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  CHECK ((state = 'verified') = (verified_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS account_deletion_fulfilments_open
  ON account_deletion_fulfilments(created_at, request_id) WHERE state <> 'verified';

CREATE TABLE IF NOT EXISTS account_deletion_bindings (
  request_id uuid NOT NULL REFERENCES account_deletion_fulfilments(request_id) ON DELETE RESTRICT,
  issuer text NOT NULL,
  subject text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_at timestamptz,
  confirmed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  confirmation text CHECK (confirmation IS NULL OR confirmation ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  PRIMARY KEY (request_id, issuer, subject),
  CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL) AND (confirmed_at IS NULL) = (confirmation IS NULL))
);

-- Evidence is never rewritten: a confirmed binding and a verified fulfilment
-- cannot change, and neither table loses rows.
CREATE OR REPLACE FUNCTION guard_account_deletion_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'account deletion evidence is kept' USING ERRCODE = '55000';
  END IF;
  IF TG_TABLE_NAME = 'account_deletion_bindings' THEN
    IF OLD.confirmed_at IS NOT NULL OR NEW.request_id <> OLD.request_id OR NEW.issuer <> OLD.issuer
       OR NEW.subject <> OLD.subject OR NEW.captured_at <> OLD.captured_at THEN
      RAISE EXCEPTION 'a confirmed or captured binding cannot change' USING ERRCODE = '55000';
    END IF;
  ELSIF OLD.state = 'verified' OR NEW.request_id <> OLD.request_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a verified fulfilment cannot change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS account_deletion_bindings_guard ON account_deletion_bindings;
CREATE TRIGGER account_deletion_bindings_guard BEFORE UPDATE OR DELETE ON account_deletion_bindings
  FOR EACH ROW EXECUTE FUNCTION guard_account_deletion_evidence();
DROP TRIGGER IF EXISTS account_deletion_fulfilments_guard ON account_deletion_fulfilments;
CREATE TRIGGER account_deletion_fulfilments_guard BEFORE UPDATE OR DELETE ON account_deletion_fulfilments
  FOR EACH ROW EXECUTE FUNCTION guard_account_deletion_evidence();

-- Captured in the completing transaction, whichever release completes it.
CREATE OR REPLACE FUNCTION capture_account_deletion_fulfilment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE captured integer;
BEGIN
  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    INSERT INTO account_deletion_fulfilments(request_id, state) VALUES (NEW.id, 'iam_pending')
      ON CONFLICT (request_id) DO NOTHING;
    INSERT INTO account_deletion_bindings(request_id, issuer, subject)
      SELECT NEW.id, l.issuer, l.subject FROM iam_subject_links l WHERE l.person_id = NEW.person_id
      ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS captured = ROW_COUNT;
    IF captured = 0 THEN
      UPDATE account_deletion_fulfilments SET state = 'review_required', updated_at = clock_timestamp()
        WHERE request_id = NEW.id AND state = 'iam_pending';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS account_deletion_requests_capture_fulfilment ON account_deletion_requests;
CREATE TRIGGER account_deletion_requests_capture_fulfilment AFTER UPDATE OF status ON account_deletion_requests
  FOR EACH ROW EXECUTE FUNCTION capture_account_deletion_fulfilment();

-- Completed before this check existed: unresolved, never assumed removed.
INSERT INTO account_deletion_fulfilments(request_id, state)
  SELECT id, 'legacy_unknown' FROM account_deletion_requests WHERE status = 'completed'
  ON CONFLICT (request_id) DO NOTHING;

INSERT INTO schema_migrations(version) VALUES ('032_account_deletion_fulfilment') ON CONFLICT (version) DO NOTHING;
