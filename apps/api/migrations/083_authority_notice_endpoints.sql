-- DLV-001: where AccessLobby sends an app its authority notices (EVT-001).
-- An app's managers set one https address; setting a new one ends the old
-- one, and clearing ends it. Sending stays off until an operator enrols the
-- app (034) and the deployment switches the publisher on. Expand-only: one
-- new table and its guard.
CREATE TABLE IF NOT EXISTS authority_notice_endpoints (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  url text NOT NULL CHECK (length(url) BETWEEN 12 AND 500 AND url ~ '^https://[^/?#@:\s]+(/[^\s#]*)?$'),
  set_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK (ended_by IS NULL OR ended_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS authority_notice_endpoints_one_open
  ON authority_notice_endpoints (application_id) WHERE ended_at IS NULL;

-- An address only ends, once. Nothing is deleted.
CREATE OR REPLACE FUNCTION guard_authority_notice_endpoint() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by']) THEN
    RAISE EXCEPTION 'An authority notice address only ends once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS authority_notice_endpoints_guard ON authority_notice_endpoints;
CREATE TRIGGER authority_notice_endpoints_guard BEFORE UPDATE OR DELETE ON authority_notice_endpoints
  FOR EACH ROW EXECUTE FUNCTION guard_authority_notice_endpoint();

INSERT INTO schema_migrations(version) VALUES ('083_authority_notice_endpoints') ON CONFLICT (version) DO NOTHING;
