-- AREV-001: an installation's owners and administrators review every open
-- reason at once and keep or end each, by a due date. Nobody reviews their
-- own access. At the due date, what was not reviewed follows the rule chosen
-- when the review started (keep or end). Expand-only: two new tables, guards
-- and an event trigger.
CREATE TABLE IF NOT EXISTS access_reviews (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 100),
  on_missed text NOT NULL CHECK (on_missed IN ('keep', 'end')),
  due_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  closed_at timestamptz,
  CHECK (due_at > created_at),
  CHECK ((state = 'closed') = (closed_at IS NOT NULL)),
  FOREIGN KEY (installation_id, organization_id) REFERENCES organization_installations (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS access_reviews_one_open ON access_reviews (installation_id) WHERE state = 'open';

CREATE TABLE IF NOT EXISTS access_review_items (
  review_id uuid NOT NULL REFERENCES access_reviews(id) ON DELETE RESTRICT,
  assignment_id uuid NOT NULL REFERENCES organization_assignments(id) ON DELETE RESTRICT,
  term_id uuid NOT NULL,
  capability text NOT NULL,
  decision text CHECK (decision IN ('keep', 'end')),
  missed boolean NOT NULL DEFAULT false,
  decided_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  PRIMARY KEY (review_id, assignment_id),
  CHECK ((decision IS NULL) = (decided_at IS NULL)),
  CHECK (NOT missed OR decided_by IS NULL)
);

-- A review closes once; an item is decided once; neither is deleted.
CREATE OR REPLACE FUNCTION guard_access_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Access reviews are kept (%)', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF TG_TABLE_NAME = 'access_reviews' THEN
    IF OLD.state <> 'open' OR NEW.state <> 'closed'
       OR (to_jsonb(NEW) - ARRAY['state', 'closed_by', 'closed_at']) <> (to_jsonb(OLD) - ARRAY['state', 'closed_by', 'closed_at']) THEN
      RAISE EXCEPTION 'An access review closes only once' USING ERRCODE = '55000';
    END IF;
  ELSIF OLD.decision IS NOT NULL OR NEW.decision IS NULL
     OR (to_jsonb(NEW) - ARRAY['decision', 'missed', 'decided_by', 'decided_at']) <> (to_jsonb(OLD) - ARRAY['decision', 'missed', 'decided_by', 'decided_at']) THEN
    RAISE EXCEPTION 'A review item is decided only once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS access_reviews_guard ON access_reviews;
CREATE TRIGGER access_reviews_guard BEFORE UPDATE OR DELETE ON access_reviews
  FOR EACH ROW EXECUTE FUNCTION guard_access_review();
DROP TRIGGER IF EXISTS access_review_items_guard ON access_review_items;
CREATE TRIGGER access_review_items_guard BEFORE UPDATE OR DELETE ON access_review_items
  FOR EACH ROW EXECUTE FUNCTION guard_access_review();

CREATE OR REPLACE FUNCTION record_access_review_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM append_authority_event('installation', NEW.installation_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'access_review.started' ELSE 'access_review.closed' END, NULL,
    jsonb_build_object('reviewId', NEW.id));
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS access_reviews_authority ON access_reviews;
CREATE TRIGGER access_reviews_authority AFTER INSERT OR UPDATE ON access_reviews
  FOR EACH ROW EXECUTE FUNCTION record_access_review_authority();

INSERT INTO schema_migrations(version) VALUES ('039_access_reviews') ON CONFLICT (version) DO NOTHING;
