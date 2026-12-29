-- NOTE-002: a person who manages apps may ask for an email when somebody asks
-- to use one of them. AccessLobby keeps no address otherwise, so a row exists
-- only while the person wants these emails: turning them off deletes it.
-- Additive only.
CREATE TABLE IF NOT EXISTS application_request_emails (
  person_id uuid PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
  -- The confirmed address of the person's own sign-in, never one that was typed.
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  chosen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Requests up to this moment need no email any more.
  notified_through timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  try_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The address refused an email. Nothing more is sent until the person turns them on again.
  failed_at timestamptz
);

INSERT INTO schema_migrations(version) VALUES ('096_application_request_emails') ON CONFLICT (version) DO NOTHING;
