-- TST-001: a test app that works at once. It can only send people back to the
-- computer it is tried on, is never listed, and lets in only the people its
-- managers name, so it needs no domain proof and no review. The database holds
-- it to that for ever: a test app cannot become a live one. Expand-only.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS test_only boolean NOT NULL DEFAULT false;

ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_test_only_check;
ALTER TABLE applications ADD CONSTRAINT applications_test_only_check CHECK (NOT test_only OR (
  redirect_uri ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?/' AND logout_uri ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?/'
  AND backchannel_logout_uri IS NULL AND platform = 'web' AND visibility = 'hidden' AND admission = 'grant_required'
  AND trust_class IN ('unreviewed', 'first_party')));

ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_check;
ALTER TABLE applications ADD CONSTRAINT applications_check CHECK (status <> 'active' OR (
  activated_at IS NOT NULL AND (origin_verified_at IS NOT NULL OR test_only)
  AND (trust_class = 'first_party' OR (trust_class = 'external' AND owner_organization_id IS NOT NULL))));

CREATE OR REPLACE FUNCTION keep_test_application_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.test_only IS DISTINCT FROM OLD.test_only THEN RAISE EXCEPTION 'A test app stays a test app'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS applications_keep_test_kind ON applications;
CREATE TRIGGER applications_keep_test_kind BEFORE UPDATE OF test_only ON applications
  FOR EACH ROW EXECUTE FUNCTION keep_test_application_kind();

-- What the private worker still has to do in the sign-in service.
CREATE TABLE IF NOT EXISTS test_applications (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  in_service boolean,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS test_applications_waiting ON test_applications (next_attempt_at)
  WHERE in_service IS DISTINCT FROM (ended_at IS NULL);
CREATE INDEX IF NOT EXISTS test_applications_by_person ON test_applications (created_by, created_at);

INSERT INTO schema_migrations(version) VALUES ('090_test_applications') ON CONFLICT (version) DO NOTHING;
