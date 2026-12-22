-- INV-001: owners and administrators invite people to an organization by
-- email address, including people who have no AccessLobby account yet. Kept
-- apart from organization_invitations, whose rows name an existing person, so
-- the previous release keeps working. Expand-only.
--
-- `email` is the lower-case address the inviter typed. It is never an identity
-- key: only a signed-in person whose sign-in proves that verified address can
-- open or answer the invitation. The mail worker clears it 30 days after the
-- invitation is answered, withdrawn or expires.
CREATE TABLE IF NOT EXISTS organization_email_invitations (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  email text CHECK (email IS NULL OR (email = lower(email) AND length(email) BETWEEN 3 AND 254)),
  role text NOT NULL CHECK (role IN ('administrator', 'member')),
  invited_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  answered_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  delivery text NOT NULL CHECK (delivery IN ('queued', 'sent', 'failed', 'not_sent')),
  delivery_attempts integer NOT NULL DEFAULT 0 CHECK (delivery_attempts BETWEEN 0 AND 5),
  delivery_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK ((status IN ('accepted', 'declined')) = (answered_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_email_invitations_one_pending
  ON organization_email_invitations (organization_id, email) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS organization_email_invitations_organization_idx
  ON organization_email_invitations (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS organization_email_invitations_email_idx
  ON organization_email_invitations (email) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS organization_email_invitations_inviter_idx
  ON organization_email_invitations (invited_by, created_at);
CREATE INDEX IF NOT EXISTS organization_email_invitations_answered_idx
  ON organization_email_invitations (answered_by) WHERE answered_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS organization_email_invitations_delivery_idx
  ON organization_email_invitations (delivery_after, id) WHERE delivery = 'queued';
CREATE INDEX IF NOT EXISTS organization_email_invitations_delivered_idx
  ON organization_email_invitations (delivered_at) WHERE delivered_at IS NOT NULL;

-- The mail worker's last report. Holds no credential or mail host.
CREATE TABLE IF NOT EXISTS mail_worker_status (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  seen_at timestamptz,
  state text NOT NULL DEFAULT 'not_set_up' CHECK (state IN ('not_set_up', 'ready', 'limited', 'mail_unavailable'))
);
INSERT INTO mail_worker_status(singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;

INSERT INTO schema_migrations(version) VALUES ('035_organization_email_invitations') ON CONFLICT (version) DO NOTHING;
