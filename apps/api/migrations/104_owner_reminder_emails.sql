-- OWN-007: owners get emails about the two owner rules (OWN-004, OWN-006)
-- before each date, and when their organization is frozen. For that AccessLobby
-- keeps the confirmed sign-in address of people who own an organization, and of
-- nobody else. The mail worker removes it once they own none.
-- Additive only. Before going back to a release without the worker's step,
-- empty organization_owner_addresses: nothing would remove old addresses.
CREATE TABLE IF NOT EXISTS organization_owner_addresses (
  person_id uuid PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
  -- The confirmed address of the person's own sign-in, never one that was typed.
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  kept_since timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  try_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The address refused an email. Nothing more is sent until it changes.
  failed_at timestamptz
);

-- What an owner was told last about an organization: the date and how near it was.
CREATE TABLE IF NOT EXISTS organization_owner_reminders (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  owners_mark text,
  managers_mark text,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, person_id)
);
CREATE INDEX IF NOT EXISTS organization_owner_reminders_person ON organization_owner_reminders(person_id, sent_at);

-- SEC-010: inside one organization the database shows only that one's rows.
ALTER TABLE organization_owner_reminders ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'organization_owner_reminders'::regclass AND polname = 'one_organization_at_a_time') THEN
    CREATE POLICY one_organization_at_a_time ON organization_owner_reminders
      USING ((SELECT nullif(current_setting('accesslobby.organization_id', true), '')) IS NULL
        OR organization_id = (SELECT nullif(current_setting('accesslobby.organization_id', true), ''))::uuid);
  END IF;
END $$;

INSERT INTO schema_migrations(version) VALUES ('104_owner_reminder_emails') ON CONFLICT (version) DO NOTHING;
