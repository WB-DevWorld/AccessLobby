-- SEC-008: a second wall between companies. While the API works inside one
-- organization, the database itself shows it only that organization's rows, so
-- a mistake in one query cannot show another company's people, names, contacts
-- or invitations. Without a named organization (a person reading their own
-- memberships, a worker, the previous release) nothing changes. Expand-only.
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['organization_memberships', 'organization_member_names', 'organization_contacts', 'organization_invitations',
      'organization_email_invitations', 'organization_departures', 'organization_units', 'organization_unit_members', 'organization_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = target::regclass AND polname = 'one_organization_at_a_time') THEN
      EXECUTE format($policy$CREATE POLICY one_organization_at_a_time ON %I
        USING ((SELECT nullif(current_setting('accesslobby.organization_id', true), '')) IS NULL
          OR organization_id = (SELECT nullif(current_setting('accesslobby.organization_id', true), ''))::uuid)$policy$, target);
    END IF;
  END LOOP;
END $$;

-- The one list by organization that had no index of its own.
CREATE INDEX IF NOT EXISTS organization_invitations_organization ON organization_invitations (organization_id, created_at DESC, id DESC);

INSERT INTO schema_migrations(version) VALUES ('089_company_separation') ON CONFLICT (version) DO NOTHING;
