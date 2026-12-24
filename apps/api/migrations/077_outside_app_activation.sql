-- EXT-003: an operator may activate an outside company's app. Migration 004
-- allowed only AccessLobby's own apps to be active. The routes that use this
-- are switched off, and an outside app still signs nobody in without a checked
-- company, an approved request and the person's own permission.
-- The rule keeps its name and still accepts every row it accepted before.
-- An outside app always belongs to an organization, the company that is checked.
ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_check;
ALTER TABLE applications ADD CONSTRAINT applications_check CHECK (status <> 'active' OR (
  activated_at IS NOT NULL AND origin_verified_at IS NOT NULL
  AND (trust_class = 'first_party' OR (trust_class = 'external' AND owner_organization_id IS NOT NULL))));

INSERT INTO schema_migrations(version) VALUES ('077_outside_app_activation') ON CONFLICT (version) DO NOTHING;
