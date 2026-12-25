-- LEG-003: which version of the terms each person accepted. Nothing is asked
-- until an application operator publishes a version, and the API refuses that
-- while the links still lead to the drafts in the public repository.
-- Additive only.

-- One row for each published version, with the pages it was published at.
CREATE TABLE IF NOT EXISTS terms_versions (
  version text PRIMARY KEY CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$'),
  terms_url text NOT NULL CHECK (char_length(terms_url) BETWEEN 12 AND 2048 AND terms_url ~ '^https://[^[:space:]]+$'),
  privacy_url text NOT NULL CHECK (char_length(privacy_url) BETWEEN 12 AND 2048 AND privacy_url ~ '^https://[^[:space:]]+$'),
  -- What is new, in the operator's words, shown to people before they agree.
  changes text NOT NULL CHECK (char_length(changes) BETWEEN 10 AND 500),
  published_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  -- Unique, so there is always exactly one newest version.
  published_at timestamptz NOT NULL DEFAULT clock_timestamp() UNIQUE,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$')
);

CREATE TABLE IF NOT EXISTS person_terms_acceptances (
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  version text NOT NULL REFERENCES terms_versions(version) ON DELETE RESTRICT,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, version)
);
CREATE INDEX IF NOT EXISTS person_terms_acceptances_version ON person_terms_acceptances(version);

CREATE OR REPLACE FUNCTION reject_terms_record_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Terms records are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS terms_versions_append_only ON terms_versions;
CREATE TRIGGER terms_versions_append_only BEFORE UPDATE OR DELETE ON terms_versions
  FOR EACH ROW EXECUTE FUNCTION reject_terms_record_changes();
DROP TRIGGER IF EXISTS terms_versions_no_truncate ON terms_versions;
CREATE TRIGGER terms_versions_no_truncate BEFORE TRUNCATE ON terms_versions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_terms_record_changes();
DROP TRIGGER IF EXISTS person_terms_acceptances_append_only ON person_terms_acceptances;
CREATE TRIGGER person_terms_acceptances_append_only BEFORE UPDATE OR DELETE ON person_terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION reject_terms_record_changes();
DROP TRIGGER IF EXISTS person_terms_acceptances_no_truncate ON person_terms_acceptances;
CREATE TRIGGER person_terms_acceptances_no_truncate BEFORE TRUNCATE ON person_terms_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION reject_terms_record_changes();

INSERT INTO schema_migrations(version) VALUES ('078_terms_acceptance') ON CONFLICT (version) DO NOTHING;
