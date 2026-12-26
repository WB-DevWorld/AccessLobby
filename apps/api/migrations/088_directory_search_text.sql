-- DIR-006: the public organization search reads an index instead of every row.
-- The searched words sit beside the listing, kept right by triggers for every
-- writer, including the previous release. Expand-only.
ALTER TABLE organization_directory_entries ADD COLUMN IF NOT EXISTS search_name text;
ALTER TABLE organization_directory_entries ADD COLUMN IF NOT EXISTS search_text text;

CREATE OR REPLACE FUNCTION fill_organization_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT lower(o.name), lower(concat_ws(' ', o.name, o.business_category, NEW.description))
    INTO NEW.search_name, NEW.search_text FROM organizations o WHERE o.id = NEW.organization_id;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER organization_directory_entries_search BEFORE INSERT OR UPDATE ON organization_directory_entries
  FOR EACH ROW EXECUTE FUNCTION fill_organization_search_text();

CREATE OR REPLACE FUNCTION refresh_organization_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE organization_directory_entries SET search_name = NULL WHERE organization_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER organizations_search_text AFTER UPDATE ON organizations
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.business_category IS DISTINCT FROM NEW.business_category)
  EXECUTE FUNCTION refresh_organization_search_text();

UPDATE organization_directory_entries SET search_name = NULL WHERE search_text IS NULL;

-- Without words, and for the order of any answer.
CREATE INDEX IF NOT EXISTS organization_directory_entries_order
  ON organization_directory_entries (search_name COLLATE "C", public_id) WHERE listed;
-- Words inside the text need PostgreSQL's own trigram extension. Where it may
-- not be added, the search gives the same answers by reading the listed rows.
DO $$
DECLARE home text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    BEGIN
      CREATE EXTENSION pg_trgm WITH SCHEMA public;
    EXCEPTION
      WHEN unique_violation OR duplicate_object THEN NULL;
      WHEN insufficient_privilege OR undefined_file OR feature_not_supported OR invalid_schema_name THEN
        RAISE NOTICE 'pg_trgm is not available; directory search reads every listed row';
    END;
  END IF;
  SELECT n.nspname INTO home FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
  IF home IS NOT NULL THEN
    EXECUTE format('CREATE INDEX IF NOT EXISTS organization_directory_entries_words ON organization_directory_entries USING gin (search_text %I.gin_trgm_ops) WHERE listed', home);
    EXECUTE format('CREATE INDEX IF NOT EXISTS organization_directory_entries_name_words ON organization_directory_entries USING gin (search_name %I.gin_trgm_ops) WHERE listed', home);
  END IF;
END $$;

INSERT INTO schema_migrations(version) VALUES ('088_directory_search_text') ON CONFLICT (version) DO NOTHING;
