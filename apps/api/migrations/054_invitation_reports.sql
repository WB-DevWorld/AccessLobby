-- INV-002: an invitation says who sent it, and the invited person can report
-- it to AccessLobby's operators. Expand-only: the previous release ignores the
-- new columns and the new table.
--
-- `inviter_name` is what the inviter typed for this invitation. It is not
-- checked, is never an identity key, and is erased 30 days after the
-- invitation ends (mail-worker.ts).
ALTER TABLE organization_invitations ADD COLUMN IF NOT EXISTS inviter_name text
  CONSTRAINT organization_invitations_inviter_name_length CHECK (char_length(inviter_name) BETWEEN 2 AND 80);
ALTER TABLE organization_email_invitations ADD COLUMN IF NOT EXISTS inviter_name text
  CONSTRAINT organization_email_invitations_inviter_name_length CHECK (char_length(inviter_name) BETWEEN 2 AND 80);

-- One report per invitation, because an invitation has one recipient. The
-- invitation is in one of two tables, so its ID carries no foreign key.
CREATE TABLE IF NOT EXISTS organization_invitation_reports (
  id uuid PRIMARY KEY,
  invitation_id uuid NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  inviter_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  reporter_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('unknown_sender', 'impersonation', 'unwanted', 'harmful')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'no_action', 'action_taken')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  reference text CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  CHECK ((status = 'open') = (closed_by IS NULL)),
  CHECK ((status = 'open') = (reference IS NULL))
);
CREATE INDEX IF NOT EXISTS organization_invitation_reports_queue_idx
  ON organization_invitation_reports (created_at, id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS organization_invitation_reports_inviter_idx
  ON organization_invitation_reports (inviter_person_id, created_at);
CREATE INDEX IF NOT EXISTS organization_invitation_reports_organization_idx
  ON organization_invitation_reports (organization_id, created_at);
CREATE INDEX IF NOT EXISTS organization_invitation_reports_reporter_idx
  ON organization_invitation_reports (reporter_person_id, created_at);

INSERT INTO schema_migrations(version) VALUES ('054_invitation_reports') ON CONFLICT (version) DO NOTHING;
