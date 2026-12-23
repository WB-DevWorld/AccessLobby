-- AIC-001: the operators' switch and monthly limit for AI, what each request
-- to the AI provider cost, and the private writer's last report. Additive only.
CREATE TABLE IF NOT EXISTS platform_ai_setting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL,
  monthly_limit_usd integer NOT NULL CHECK (monthly_limit_usd BETWEEN 1 AND 1000),
  version bigint NOT NULL CHECK (version >= 1),
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  changed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- Written before a request leaves, with a reserved amount, and settled once
-- afterwards. A crash in between therefore counts as money spent.
CREATE TABLE IF NOT EXISTS ai_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feature text NOT NULL CHECK (feature ~ '^[a-z_]{1,40}$'),
  application_id uuid REFERENCES applications(id) ON DELETE RESTRICT,
  -- 'unknown' keeps the reserved amount: the provider may have charged for it.
  state text NOT NULL DEFAULT 'started' CHECK (state IN ('started','answered','not_billed','unknown')),
  -- Millionths of a US dollar.
  cost_micros bigint NOT NULL CHECK (cost_micros >= 0),
  model text CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 100),
  input_tokens bigint CHECK (input_tokens >= 0),
  output_tokens bigint CHECK (output_tokens >= 0),
  searches integer CHECK (searches >= 0),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  CHECK ((state = 'started') = (settled_at IS NULL))
);
CREATE INDEX IF NOT EXISTS ai_requests_started_idx ON ai_requests(started_at);
CREATE INDEX IF NOT EXISTS ai_requests_application_idx ON ai_requests(application_id);
CREATE OR REPLACE FUNCTION protect_ai_requests() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.state = 'started' AND NEW.state <> 'started' AND NEW.id = OLD.id AND NEW.feature = OLD.feature
       AND NEW.application_id IS NOT DISTINCT FROM OLD.application_id AND NEW.started_at = OLD.started_at THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'AI requests are settled once and kept (%)', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS ai_requests_settled_once ON ai_requests;
CREATE TRIGGER ai_requests_settled_once BEFORE UPDATE OR DELETE ON ai_requests
  FOR EACH ROW EXECUTE FUNCTION protect_ai_requests();
DROP TRIGGER IF EXISTS ai_requests_no_truncate ON ai_requests;
CREATE TRIGGER ai_requests_no_truncate BEFORE TRUNCATE ON ai_requests
  FOR EACH STATEMENT EXECUTE FUNCTION protect_ai_requests();

-- What the writer last said about itself. It never holds the key.
CREATE TABLE IF NOT EXISTS ai_writer_report (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  state text NOT NULL CHECK (state ~ '^[a-z_]{1,40}$'),
  daily_limit integer NOT NULL CHECK (daily_limit BETWEEN 0 AND 500),
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO schema_migrations(version) VALUES ('072_ai_controls') ON CONFLICT (version) DO NOTHING;
