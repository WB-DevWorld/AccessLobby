-- ORG-003: an operator can suspend an organization that breaks the rules, and
-- lift the suspension again. organizations.status has existed since 003 and
-- every reader already treats a suspended organization as unusable; until now
-- nothing could set it. This adds the record of each decision. Expand-only:
-- one new table, its guard and one event trigger. The previous release runs
-- on it, and keeps honouring a suspension that was made.
CREATE TABLE IF NOT EXISTS organization_standing_changes (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  -- 1 for the first decision, then upwards. The newest one is the current one.
  version bigint NOT NULL CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('active', 'suspended')),
  -- Why, as a fixed choice. Only a suspension has one.
  reason text CHECK (reason ~ '^[a-z_]{1,40}$'),
  reference text NOT NULL CHECK (length(reference) BETWEEN 4 AND 120),
  changed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, version),
  CHECK ((status = 'suspended') = (reason IS NOT NULL))
);

CREATE OR REPLACE FUNCTION guard_organization_standing_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Decisions about an organization are kept (%)', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
CREATE OR REPLACE TRIGGER organization_standing_changes_guard BEFORE UPDATE OR DELETE ON organization_standing_changes
  FOR EACH ROW EXECUTE FUNCTION guard_organization_standing_change();

-- SEC-008: inside one organization the database shows only that one's rows.
ALTER TABLE organization_standing_changes ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'organization_standing_changes'::regclass AND polname = 'one_organization_at_a_time') THEN
    CREATE POLICY one_organization_at_a_time ON organization_standing_changes
      USING ((SELECT nullif(current_setting('accesslobby.organization_id', true), '')) IS NULL
        OR organization_id = (SELECT nullif(current_setting('accesslobby.organization_id', true), ''))::uuid);
  END IF;
END $$;

-- EVT-001: 034 records the change in the organization's own stream. The apps
-- the organization uses follow its installations, so each of those streams
-- moves on too: an app that remembers an answer then asks again.
CREATE OR REPLACE FUNCTION record_organization_standing_for_installations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM append_authority_event('installation', i.id,
      CASE WHEN NEW.status = 'active' THEN 'installation.organization_reactivated' ELSE 'installation.organization_suspended' END,
      NULL, '{}'::jsonb)
      FROM (SELECT id FROM organization_installations WHERE organization_id = NEW.id AND state = 'confirmed' ORDER BY id) i;
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER organizations_installations_authority AFTER UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION record_organization_standing_for_installations();

INSERT INTO schema_migrations(version) VALUES ('097_organization_standing') ON CONFLICT (version) DO NOTHING;
