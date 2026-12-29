-- MRG-001: one person joins two AccessLobby accounts. Signing in to both is the
-- proof, both accounts are warned, and the change waits 7 days. Afterwards it
-- can be undone for 30 days. Expand-only; nothing here runs until the feature
-- is switched on.
CREATE TABLE IF NOT EXISTS account_merges (
  id uuid PRIMARY KEY,
  first_person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  second_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  closing_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('proving', 'joined', 'waiting', 'merged', 'finished', 'stopped', 'undone')),
  -- Only the fingerprint of the one-time code that ties the two sign-ins together.
  code_hash text CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  -- Kept to warn both accounts, and removed when the merge ends.
  first_email text CHECK (length(first_email) BETWEEN 3 AND 254),
  second_email text CHECK (length(second_email) BETWEEN 3 AND 254),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  proof_ends_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  confirmed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  wait_ends_at timestamptz,
  merged_at timestamptz,
  undo_until timestamptz,
  -- The closed account's status version, so that a later change is never undone with it.
  closed_status_version bigint,
  ended_at timestamptz,
  ended_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  end_reason text CHECK (end_reason IN ('account_stopped', 'owner_stopped', 'proof_expired', 'replaced', 'warning_failed', 'account_changed', 'not_allowed', 'restored')),
  CHECK (second_person_id IS NULL OR second_person_id <> first_person_id),
  CHECK (closing_person_id IS NULL OR closing_person_id IN (first_person_id, second_person_id)),
  CHECK ((status = 'proving') <= (second_person_id IS NULL AND code_hash IS NOT NULL)),
  CHECK (status NOT IN ('joined', 'waiting', 'merged', 'finished', 'undone') OR second_person_id IS NOT NULL),
  CHECK (num_nonnulls(confirmed_at, confirmed_by, wait_ends_at, closing_person_id) IN (0, 4)),
  CHECK (status NOT IN ('waiting', 'merged', 'finished', 'undone') OR confirmed_at IS NOT NULL),
  CHECK (num_nonnulls(merged_at, undo_until, closed_status_version) IN (0, 3)),
  CHECK ((status IN ('merged', 'finished', 'undone')) = (merged_at IS NOT NULL)),
  CHECK ((status IN ('finished', 'stopped', 'undone')) = (ended_at IS NOT NULL)),
  CHECK ((status = 'stopped') = (end_reason IS NOT NULL)),
  CHECK (ended_at IS NULL OR (first_email IS NULL AND second_email IS NULL AND code_hash IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS account_merges_code ON account_merges(code_hash) WHERE code_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS account_merges_first_open ON account_merges(first_person_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS account_merges_second_open ON account_merges(second_person_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS account_merges_first ON account_merges(first_person_id, created_at DESC);
CREATE INDEX IF NOT EXISTS account_merges_second ON account_merges(second_person_id, created_at DESC);
CREATE INDEX IF NOT EXISTS account_merges_closing ON account_merges(closing_person_id) WHERE closing_person_id IS NOT NULL;

-- The apps whose data the person accepted may stay behind, one by one.
CREATE TABLE IF NOT EXISTS account_merge_apps (
  merge_id uuid NOT NULL REFERENCES account_merges(id) ON DELETE RESTRICT,
  client_id text NOT NULL CHECK (client_id ~ '^[a-z0-9_-]{1,80}$'),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (merge_id, client_id)
);

-- An owner agreed that the account that stays gets the higher role in their organization.
CREATE TABLE IF NOT EXISTS account_merge_roles (
  merge_id uuid NOT NULL REFERENCES account_merges(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('owner', 'administrator')),
  confirmed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (merge_id, organization_id)
);
CREATE INDEX IF NOT EXISTS account_merge_roles_organization ON account_merge_roles(organization_id);

-- What moved, so that an undo gives back exactly that.
CREATE TABLE IF NOT EXISTS account_merge_moves (
  merge_id uuid NOT NULL REFERENCES account_merges(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('membership', 'application', 'application_group', 'test_application', 'favourite', 'machine')),
  target_id uuid NOT NULL,
  organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at timestamptz,
  PRIMARY KEY (merge_id, kind, target_id),
  CHECK (kind <> 'membership' OR organization_id = target_id)
);
CREATE INDEX IF NOT EXISTS account_merge_moves_organization ON account_merge_moves(organization_id) WHERE organization_id IS NOT NULL;

-- Emails to the two accounts. The address goes as soon as the email is sent or given up.
CREATE TABLE IF NOT EXISTS account_merge_mails (
  id uuid PRIMARY KEY,
  merge_id uuid NOT NULL REFERENCES account_merges(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('waiting', 'merged', 'stopped', 'undone')),
  email text CHECK (length(email) BETWEEN 3 AND 254),
  delivery text NOT NULL DEFAULT 'queued' CHECK (delivery IN ('queued', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  send_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  UNIQUE (merge_id, person_id, kind),
  CHECK ((delivery = 'queued') = (email IS NOT NULL)),
  CHECK ((delivery = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS account_merge_mails_queue ON account_merge_mails(send_after, id) WHERE delivery = 'queued';
CREATE INDEX IF NOT EXISTS account_merge_mails_sent ON account_merge_mails(sent_at) WHERE sent_at IS NOT NULL;

-- SEC-010: once the API names one organization, only that organization's rows are visible.
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['account_merge_roles', 'account_merge_moves'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = target::regclass AND polname = 'one_organization_at_a_time') THEN
      EXECUTE format($q$CREATE POLICY one_organization_at_a_time ON %I USING (
        (SELECT nullif(current_setting('accesslobby.organization_id', true), '')) IS NULL
        OR organization_id = (SELECT nullif(current_setting('accesslobby.organization_id', true), ''))::uuid)$q$, target);
    END IF;
  END LOOP;
END $$;

INSERT INTO schema_migrations(version) VALUES ('099_account_merges') ON CONFLICT (version) DO NOTHING;
