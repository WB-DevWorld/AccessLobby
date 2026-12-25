-- LEAVE-001: what one departure ended, app by app, written in the same
-- transaction as the end of the membership. Whether an app has closed its side
-- is worked out when someone looks. Expand-only: the previous release ignores both tables.
CREATE TABLE IF NOT EXISTS organization_departures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('left', 'removed')),
  ended_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS organization_departures_recent ON organization_departures (organization_id, ended_at DESC, id);
CREATE INDEX IF NOT EXISTS organization_departures_person ON organization_departures (person_id);

CREATE TABLE IF NOT EXISTS organization_departure_apps (
  departure_id uuid NOT NULL REFERENCES organization_departures(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  -- The person's own entry to an app this organization owns.
  entry_ended boolean NOT NULL,
  -- What the organization let the person do in the app.
  access_ended boolean NOT NULL,
  -- Sessions the app was still asking AccessLobby about at that moment.
  open_sessions integer NOT NULL CHECK (open_sessions >= 0),
  -- The notice sent to the app about it, when the app receives notices.
  notice_event_id uuid REFERENCES authority_events(id) ON DELETE RESTRICT,
  PRIMARY KEY (departure_id, application_id)
);

CREATE OR REPLACE FUNCTION guard_organization_departure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Departures are never changed or deleted (%)', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
DROP TRIGGER IF EXISTS organization_departures_guard ON organization_departures;
CREATE TRIGGER organization_departures_guard BEFORE UPDATE OR DELETE ON organization_departures
  FOR EACH ROW EXECUTE FUNCTION guard_organization_departure();
DROP TRIGGER IF EXISTS organization_departure_apps_guard ON organization_departure_apps;
CREATE TRIGGER organization_departure_apps_guard BEFORE UPDATE OR DELETE ON organization_departure_apps
  FOR EACH ROW EXECUTE FUNCTION guard_organization_departure();

INSERT INTO schema_migrations(version) VALUES ('087_organization_departures') ON CONFLICT (version) DO NOTHING;
