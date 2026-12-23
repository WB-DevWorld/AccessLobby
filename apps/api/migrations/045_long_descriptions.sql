-- DIR-002: the longer text on a listed app's public page. AI writes the first
-- one; the owner may edit or accept it, or write their own. Additive only.
CREATE TABLE IF NOT EXISTS application_long_descriptions (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  -- Null after the owner removed the text.
  body text CHECK (body IS NULL OR char_length(body) BETWEEN 40 AND 4000),
  -- 'ai' carries the public "Written by AI" label; the other two do not.
  origin text NOT NULL CHECK (origin IN ('ai','accepted','owner')),
  sources jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sources) = 'array'),
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  CHECK ((origin = 'ai') = (changed_by IS NULL)),
  CHECK (body IS NOT NULL OR origin = 'owner')
);

-- Private record of who wrote, edited, accepted or removed each text. It
-- outlives the public label. 'started' and 'failed' record the AI's attempts.
CREATE TABLE IF NOT EXISTS application_description_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('started','failed','written_by_ai','edited','accepted','removed')),
  actor_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT,
  model text CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 100),
  body text,
  -- For the AI's own text: each sentence with the page and words it rests on.
  evidence jsonb,
  detail text CHECK (detail IS NULL OR detail ~ '^[a-z_]{1,60}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action IN ('started','failed','written_by_ai')) = (actor_person_id IS NULL))
);
CREATE INDEX IF NOT EXISTS application_description_history_application_idx ON application_description_history(application_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS application_description_history_started_idx ON application_description_history(occurred_at) WHERE action = 'started';
-- Its own guard, so this migration does not depend on 018's function.
CREATE OR REPLACE FUNCTION reject_description_history_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Description history is append-only (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS application_description_history_append_only ON application_description_history;
CREATE TRIGGER application_description_history_append_only BEFORE UPDATE OR DELETE ON application_description_history
  FOR EACH ROW EXECUTE FUNCTION reject_description_history_changes();
DROP TRIGGER IF EXISTS application_description_history_no_truncate ON application_description_history;
CREATE TRIGGER application_description_history_no_truncate BEFORE TRUNCATE ON application_description_history
  FOR EACH STATEMENT EXECUTE FUNCTION reject_description_history_changes();

-- One request per app for the private writer.
CREATE TABLE IF NOT EXISTS application_description_jobs (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  not_before timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'running') = (lease IS NOT NULL AND lease_expires_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS application_description_jobs_waiting_idx
  ON application_description_jobs(not_before) WHERE status IN ('queued','running');

-- Apps listed before this release wait in the same queue.
INSERT INTO application_description_jobs(application_id)
  SELECT application_id FROM application_directory_entries WHERE listed ON CONFLICT (application_id) DO NOTHING;

INSERT INTO schema_migrations(version) VALUES ('045_long_descriptions') ON CONFLICT (version) DO NOTHING;
