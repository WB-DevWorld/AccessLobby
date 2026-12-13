-- ADR 033: each app's sign-up can be open or closed, separately from its
-- admission policy and visibility. Closed means no new person joins the app:
-- the sign-in gateway refuses new accounts started from that app, and app
-- entry refuses people who are not already members. Existing members, and
-- people with a current entry grant, still enter. Default for every app: open.
-- Additive only. 023 is left for the connected-apps change (PR 197).
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signup_open boolean NOT NULL DEFAULT true;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signup_version bigint NOT NULL DEFAULT 1 CHECK (signup_version >= 1);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signup_changed_at timestamptz;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signup_changed_by uuid REFERENCES persons(id) ON DELETE RESTRICT;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signup_changed_as text CHECK (signup_changed_as IN ('owner', 'operator'));
ALTER TABLE applications ADD COLUMN IF NOT EXISTS signup_reference text
  CHECK (signup_reference ~ '^[A-Za-z0-9._:/-]{4,120}$');

-- People who have entered an app through AccessLobby. Written on the first
-- admitted app entry. It is the membership that a closed sign-up keeps open;
-- it grants nothing by itself while the app's sign-up is open.
CREATE TABLE IF NOT EXISTS application_members (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  first_entered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, person_id)
);
CREATE INDEX IF NOT EXISTS application_members_person_idx ON application_members(person_id);

-- Everyone who already used an app stays a member: recorded app sessions and
-- entry grants (any state, since the grant itself still decides entry).
INSERT INTO application_members(application_id, person_id, first_entered_at)
SELECT a.id, r.person_id, min(r.created_at) FROM peer_session_receipts r JOIN applications a ON a.client_id = r.client_id
GROUP BY a.id, r.person_id
ON CONFLICT (application_id, person_id) DO NOTHING;
INSERT INTO application_members(application_id, person_id, first_entered_at)
SELECT application_id, person_id, granted_at FROM application_grants
ON CONFLICT (application_id, person_id) DO NOTHING;
-- The connected-apps record (migration 023) when it is present.
DO $$ BEGIN
  IF to_regclass('person_application_connections') IS NOT NULL THEN
    INSERT INTO application_members(application_id, person_id, first_entered_at)
    SELECT a.id, c.person_id, c.first_connected_at FROM person_application_connections c
    JOIN applications a ON a.client_id = c.client_id
    ON CONFLICT (application_id, person_id) DO NOTHING;
  END IF;
END $$;

INSERT INTO schema_migrations(version) VALUES ('024_application_signup') ON CONFLICT (version) DO NOTHING;
