-- MEM-001 (audit EX05): rejoining an organization must not erase the earlier
-- membership. organization_memberships keeps one current row per organization
-- and person (unchanged, so the previous release still works). When a left or
-- removed row is made active again, this trigger first copies the ended term
-- into organization_membership_terms, an append-only record of past terms
-- with their own role, start and end. It works for every writer, including
-- the previous API release. Expand-only.
CREATE TABLE IF NOT EXISTS organization_membership_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('owner', 'administrator', 'member')),
  status text NOT NULL CHECK (status IN ('left', 'removed')),
  joined_at timestamptz NOT NULL,
  ended_at timestamptz,
  archived_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS organization_membership_terms_pair_idx
  ON organization_membership_terms (organization_id, person_id, joined_at);
CREATE INDEX IF NOT EXISTS organization_membership_terms_person_idx
  ON organization_membership_terms (person_id, joined_at);

CREATE OR REPLACE FUNCTION archive_organization_membership_term() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'active' AND NEW.status = 'active' THEN
    INSERT INTO organization_membership_terms(organization_id, person_id, role, status, joined_at, ended_at)
    VALUES (OLD.organization_id, OLD.person_id, OLD.role, OLD.status, OLD.joined_at, OLD.ended_at);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS organization_memberships_archive_term ON organization_memberships;
CREATE TRIGGER organization_memberships_archive_term BEFORE UPDATE ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION archive_organization_membership_term();

-- Past terms are history: never edited or deleted. Its own guard, so this
-- migration does not depend on 018's function.
CREATE OR REPLACE FUNCTION reject_membership_term_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Membership terms are append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS organization_membership_terms_append_only ON organization_membership_terms;
CREATE TRIGGER organization_membership_terms_append_only BEFORE UPDATE OR DELETE ON organization_membership_terms
  FOR EACH ROW EXECUTE FUNCTION reject_membership_term_changes();
DROP TRIGGER IF EXISTS organization_membership_terms_no_truncate ON organization_membership_terms;
CREATE TRIGGER organization_membership_terms_no_truncate BEFORE TRUNCATE ON organization_membership_terms
  FOR EACH STATEMENT EXECUTE FUNCTION reject_membership_term_changes();

INSERT INTO schema_migrations(version) VALUES ('029_membership_terms') ON CONFLICT (version) DO NOTHING;
