-- CNS-001 (rules PRV-001): what an outside company may ask a person to share,
-- and what each person decided. Nothing here opens AccessLobby to an outside
-- company: migration 004 still refuses to activate an external application, and
-- a permission counts only for an active one. Additive only.

-- Rules 2, 5 and 6. One purpose per request. A changed request is a new version.
CREATE TABLE IF NOT EXISTS sharing_requests (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  owner_organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  purpose_code text NOT NULL CHECK (purpose_code ~ '^[a-z][a-z0-9_]{1,39}$'),
  version integer NOT NULL CHECK (version >= 1),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 10 AND 300),
  name_need text NOT NULL CHECK (name_need IN ('none', 'optional', 'needed')),
  email_need text NOT NULL CHECK (email_need IN ('none', 'optional', 'needed')),
  needed_reason text CHECK (length(needed_reason) BETWEEN 10 AND 500),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected')),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_reference text CHECK (decision_reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  UNIQUE (application_id, purpose_code, version),
  UNIQUE (id, application_id, purpose_code),
  CONSTRAINT sharing_requests_needed_reason CHECK (('needed' IN (name_need, email_need)) = (needed_reason IS NOT NULL)),
  CONSTRAINT sharing_requests_decision CHECK (num_nonnulls(decided_by, decided_at, decision_reference) IN (0, 3)
    AND ((status = 'requested') = (decided_by IS NULL)) AND (decided_by IS NULL OR decided_by <> created_by))
);
CREATE UNIQUE INDEX IF NOT EXISTS sharing_requests_one_open ON sharing_requests(application_id, purpose_code) WHERE status = 'requested';

-- Rule 9. Every decision, with the exact words shown. No name or email address.
CREATE TABLE IF NOT EXISTS sharing_decisions (
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL,
  purpose_code text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  request_id uuid NOT NULL,
  choice text NOT NULL CHECK (choice IN ('allowed', 'refused', 'withdrawn')),
  share_name boolean NOT NULL DEFAULT false,
  share_email boolean NOT NULL DEFAULT false,
  wording text NOT NULL CHECK (length(wording) BETWEEN 1 AND 6000),
  language text NOT NULL CHECK (language ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ask_again_at timestamptz,
  PRIMARY KEY (person_id, application_id, purpose_code, version),
  FOREIGN KEY (request_id, application_id, purpose_code) REFERENCES sharing_requests(id, application_id, purpose_code) ON DELETE RESTRICT,
  CONSTRAINT sharing_decisions_items CHECK (choice = 'allowed' OR NOT (share_name OR share_email)),
  -- Rule 7: sharing a name or email address always has a date to ask again.
  CONSTRAINT sharing_decisions_ask_again CHECK ((ask_again_at IS NOT NULL) = (share_name OR share_email) AND (ask_again_at IS NULL OR ask_again_at > decided_at))
);
CREATE INDEX IF NOT EXISTS sharing_decisions_request ON sharing_decisions(request_id);

-- Rule 7: when a permission was last used, so an unused one is asked again.
CREATE TABLE IF NOT EXISTS sharing_uses (
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  purpose_code text NOT NULL,
  last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, application_id, purpose_code)
);

CREATE OR REPLACE FUNCTION guard_sharing_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Sharing requests are never deleted'; END IF;
  IF OLD.status <> 'requested' THEN RAISE EXCEPTION 'A decided sharing request cannot change'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_reference'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_reference'])
    THEN RAISE EXCEPTION 'A sharing request cannot be edited; send a new version'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sharing_requests_guard ON sharing_requests;
CREATE TRIGGER sharing_requests_guard BEFORE UPDATE OR DELETE ON sharing_requests
  FOR EACH ROW EXECUTE FUNCTION guard_sharing_request();
DROP TRIGGER IF EXISTS sharing_requests_no_truncate ON sharing_requests;
CREATE TRIGGER sharing_requests_no_truncate BEFORE TRUNCATE ON sharing_requests
  FOR EACH STATEMENT EXECUTE FUNCTION guard_sharing_request();

CREATE OR REPLACE FUNCTION reject_sharing_record_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sharing records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS sharing_decisions_append_only ON sharing_decisions;
CREATE TRIGGER sharing_decisions_append_only BEFORE UPDATE OR DELETE ON sharing_decisions
  FOR EACH ROW EXECUTE FUNCTION reject_sharing_record_changes();
DROP TRIGGER IF EXISTS sharing_decisions_no_truncate ON sharing_decisions;
CREATE TRIGGER sharing_decisions_no_truncate BEFORE TRUNCATE ON sharing_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_sharing_record_changes();

INSERT INTO schema_migrations(version) VALUES ('042_sharing_permissions') ON CONFLICT (version) DO NOTHING;
