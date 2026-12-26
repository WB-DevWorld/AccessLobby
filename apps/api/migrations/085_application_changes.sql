-- CHG-001: the owner of an active app asks to change its address or who can
-- enter it. The app keeps its present settings in `applications` until a
-- reviewed change is put in place, so a release that does not know this table
-- is unaffected. Additive only.
CREATE TABLE IF NOT EXISTS application_change_requests (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Why, in the owner's words, for the person who reviews it.
  note text NOT NULL CHECK (length(note) BETWEEN 10 AND 500),
  -- The app exactly as it was when the owner asked. If anything else about it changes, this request no longer applies.
  base_configuration_hash text NOT NULL CHECK (base_configuration_hash ~ '^[a-f0-9]{64}$'),
  from_redirect_uri text NOT NULL,
  from_logout_uri text NOT NULL,
  from_backchannel_logout_uri text,
  from_admission text NOT NULL CHECK (from_admission IN ('authenticated_open', 'grant_required')),
  redirect_uri text NOT NULL,
  logout_uri text NOT NULL,
  backchannel_logout_uri text,
  admission text NOT NULL CHECK (admission IN ('authenticated_open', 'grant_required')),
  origin_challenge text NOT NULL,
  origin_verified_at timestamptz,
  origin_verified_host text,
  -- requested: waits for proof or review. approved: the owner chooses when to switch.
  -- switching: the private worker is moving the sign-in service. The rest are ended.
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'switching', 'done', 'declined', 'withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  reviewed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_reference text CHECK (review_reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  review_note text CHECK (length(review_note) BETWEEN 10 AND 500),
  reviewer_grant_version bigint,
  reviewer_person_version bigint,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  problem text CHECK (problem IN ('sign_in_service_unavailable', 'sign_in_settings_differ', 'address_proof_missing',
    'address_proof_unavailable', 'application_changed', 'review_not_current')),
  closed_at timestamptz,
  CONSTRAINT application_change_requests_changes CHECK ((redirect_uri, logout_uri, backchannel_logout_uri, admission)
    IS DISTINCT FROM (from_redirect_uri, from_logout_uri, from_backchannel_logout_uri, from_admission)),
  CONSTRAINT application_change_requests_closed CHECK ((status IN ('done', 'declined', 'withdrawn')) = (closed_at IS NOT NULL)),
  CONSTRAINT application_change_requests_review CHECK (num_nonnulls(reviewed_by, reviewed_at, review_reference, reviewer_grant_version, reviewer_person_version) IN (0, 5)
    AND (status NOT IN ('approved', 'switching', 'done', 'declined') OR reviewed_by IS NOT NULL)
    AND (status <> 'requested' OR reviewed_by IS NULL)),
  -- Nobody decides their own request.
  CONSTRAINT application_change_requests_independent CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by),
  -- A new address is never approved without its DNS proof.
  CONSTRAINT application_change_requests_proof CHECK (status NOT IN ('approved', 'switching', 'done') OR origin_verified_at IS NOT NULL
    OR (redirect_uri, logout_uri, backchannel_logout_uri) IS NOT DISTINCT FROM (from_redirect_uri, from_logout_uri, from_backchannel_logout_uri))
);
CREATE UNIQUE INDEX IF NOT EXISTS application_change_requests_one_open ON application_change_requests(application_id)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS application_change_requests_history ON application_change_requests(application_id, requested_at);
CREATE INDEX IF NOT EXISTS application_change_requests_work ON application_change_requests(next_attempt_at) WHERE status = 'switching';

-- What was asked is what is reviewed and put in place. An ended request is a record.
CREATE OR REPLACE FUNCTION guard_application_change_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Application change requests are never deleted'; END IF;
  IF OLD.closed_at IS NOT NULL THEN RAISE EXCEPTION 'An ended application change request cannot change'; END IF;
  IF (NEW.id, NEW.application_id, NEW.requested_by, NEW.requested_at, NEW.note, NEW.base_configuration_hash,
      NEW.from_redirect_uri, NEW.from_logout_uri, NEW.from_backchannel_logout_uri, NEW.from_admission,
      NEW.redirect_uri, NEW.logout_uri, NEW.backchannel_logout_uri, NEW.admission, NEW.origin_challenge)
    IS DISTINCT FROM (OLD.id, OLD.application_id, OLD.requested_by, OLD.requested_at, OLD.note, OLD.base_configuration_hash,
      OLD.from_redirect_uri, OLD.from_logout_uri, OLD.from_backchannel_logout_uri, OLD.from_admission,
      OLD.redirect_uri, OLD.logout_uri, OLD.backchannel_logout_uri, OLD.admission, OLD.origin_challenge)
    THEN RAISE EXCEPTION 'What an owner asked for cannot change; ask again'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS application_change_requests_guard ON application_change_requests;
CREATE TRIGGER application_change_requests_guard BEFORE UPDATE OR DELETE ON application_change_requests
  FOR EACH ROW EXECUTE FUNCTION guard_application_change_request();
DROP TRIGGER IF EXISTS application_change_requests_no_truncate ON application_change_requests;
CREATE TRIGGER application_change_requests_no_truncate BEFORE TRUNCATE ON application_change_requests
  FOR EACH STATEMENT EXECUTE FUNCTION guard_application_change_request();

INSERT INTO schema_migrations(version) VALUES ('085_application_changes') ON CONFLICT (version) DO NOTHING;
