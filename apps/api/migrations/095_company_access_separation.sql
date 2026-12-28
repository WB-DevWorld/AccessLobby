-- SEC-010: the second wall between companies (SEC-008) now also covers who may
-- use which app in a company, jobs, guests, lent access, reviews and the staff
-- import. The rule is the same: once the API names one organization in its
-- transaction, the database shows and accepts only that organization's rows.
-- Without a named organization (the schedulers, a person's own data, the
-- previous release) nothing changes. Expand-only.
DO $$
DECLARE target text; rule text;
  named CONSTANT text := $q$(SELECT nullif(current_setting('accesslobby.organization_id', true), ''))$q$;
BEGIN
  FOR target, rule IN SELECT * FROM (VALUES
      ('organization_membership_periods', 'organization_id = %1$s::uuid'),
      ('organization_membership_terms', 'organization_id = %1$s::uuid'),
      ('organization_assignments', 'organization_id = %1$s::uuid'),
      ('assignment_groups', 'organization_id = %1$s::uuid'),
      ('assignment_group_members', 'organization_id = %1$s::uuid'),
      ('organization_access_requests', 'organization_id = %1$s::uuid'),
      ('access_reviews', 'organization_id = %1$s::uuid'),
      ('access_review_schedules', 'organization_id = %1$s::uuid'),
      ('organization_delegations', 'organization_id = %1$s::uuid'),
      ('organization_external_participants', 'organization_id = %1$s::uuid'),
      ('organization_job_rules', 'organization_id = %1$s::uuid'),
      ('organization_member_jobs', 'organization_id = %1$s::uuid'),
      ('organization_unit_app_rules', 'organization_id = %1$s::uuid'),
      ('organization_unit_events', 'organization_id = %1$s::uuid'),
      ('staff_import_settings', 'organization_id = %1$s::uuid'),
      ('staff_import_keys', 'organization_id = %1$s::uuid'),
      ('staff_import_people', 'organization_id = %1$s::uuid'),
      -- An installation has two sides: the company that uses the app and the one that publishes it.
      ('organization_installations', '(organization_id = %1$s::uuid OR publisher_organization_id = %1$s::uuid)'),
      -- These name their company only through the record they belong to.
      ('access_review_items', 'EXISTS (SELECT 1 FROM access_reviews r WHERE r.id = review_id AND r.organization_id = %1$s::uuid)'),
      ('organization_job_rule_effects', 'EXISTS (SELECT 1 FROM organization_job_rules r WHERE r.id = rule_id AND r.organization_id = %1$s::uuid)'),
      ('organization_departure_apps', 'EXISTS (SELECT 1 FROM organization_departures d WHERE d.id = departure_id AND d.organization_id = %1$s::uuid)'),
      ('organization_rule_renewals', 'EXISTS (SELECT 1 FROM organization_installations i WHERE i.id = installation_id AND i.organization_id = %1$s::uuid)')
    ) AS tables(name, own_rows) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = target::regclass AND polname = 'one_organization_at_a_time') THEN
      EXECUTE format('CREATE POLICY one_organization_at_a_time ON %I USING (%s IS NULL OR %s)', target, named, format(rule, named));
    END IF;
  END LOOP;
END $$;

INSERT INTO schema_migrations(version) VALUES ('095_company_access_separation') ON CONFLICT (version) DO NOTHING;
