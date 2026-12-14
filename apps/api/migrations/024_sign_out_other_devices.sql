-- SES-006: "Sign out other devices". One row per person holds the moment they
-- last used it and the one sign-in that stays. A sign-in whose password was
-- typed before not_before, other than the kept one, is refused. The row
-- grants nothing and stores no device, address or browser details.
CREATE TABLE IF NOT EXISTS person_device_cutoffs (
  person_id uuid PRIMARY KEY REFERENCES persons(id) ON DELETE RESTRICT,
  not_before bigint NOT NULL CHECK (not_before > 0),
  kept_issuer text NOT NULL CHECK (kept_issuer <> ''),
  kept_sid text NOT NULL CHECK (kept_sid <> ''),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The action is kept in the person's own security history. Only the allowed
-- list is widened; migration 023 already lets the count be zero.
ALTER TABLE account_security_events DROP CONSTRAINT IF EXISTS account_security_events_action_check;
ALTER TABLE account_security_events ADD CONSTRAINT account_security_events_action_check
  CHECK (action IN ('app_session_ended', 'app_disconnected', 'other_devices_signed_out'));

-- Typing the password again in a browser keeps the same sign-in session at the
-- sign-in service and only moves its sign-in time (auth_time). An ended mark
-- therefore needs its own time: it covers sign-ins up to ended_at, and a later
-- password entry is a new sign-in. Marks that already exist count as made now.
-- A receipt without auth_time, like a token without it, always stays covered.
ALTER TABLE revoked_oidc_sessions ADD COLUMN IF NOT EXISTS ended_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE peer_session_receipts ADD COLUMN IF NOT EXISTS auth_time bigint CHECK (auth_time >= 0);

INSERT INTO schema_migrations(version) VALUES ('024_sign_out_other_devices') ON CONFLICT (version) DO NOTHING;
