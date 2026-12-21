-- MEM-001 (audit EX05): each time a person joins an organization starts a new
-- membership term. Leaving or removal ends the term; a later invitation adds a
-- new row instead of reopening the old one, so the earlier term keeps its own
-- role, start and end. At most one term per person and organization is active.
-- Existing rows keep their values and receive an id. Safe to run twice.
ALTER TABLE organization_memberships ADD COLUMN IF NOT EXISTS id uuid;
UPDATE organization_memberships SET id = gen_random_uuid() WHERE id IS NULL;
ALTER TABLE organization_memberships ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE organization_memberships ALTER COLUMN id SET NOT NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'organization_memberships'::regclass
      AND contype = 'p' AND conname = 'organization_memberships_pkey'
      AND array_length(conkey, 1) = 2) THEN
    ALTER TABLE organization_memberships DROP CONSTRAINT organization_memberships_pkey;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'organization_memberships'::regclass AND contype = 'p') THEN
    ALTER TABLE organization_memberships ADD CONSTRAINT organization_memberships_pkey PRIMARY KEY (id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS organization_memberships_one_active_idx
  ON organization_memberships (organization_id, person_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS organization_memberships_terms_idx
  ON organization_memberships (organization_id, person_id, joined_at DESC);

INSERT INTO schema_migrations(version) VALUES ('028_membership_terms') ON CONFLICT (version) DO NOTHING;
