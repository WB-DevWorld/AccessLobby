-- ADR 034: queued activation jobs run automatically in the private activation
-- worker, so operators activate apps from the console without server access.
-- One row holds the operator's on/off switch and the worker's last report.
-- The worker holds no IAM credential in the database; this table records none.
CREATE TABLE IF NOT EXISTS activation_automation_setting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  reference text NOT NULL DEFAULT 'default-on' CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  changed_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now(),
  -- Written only by the worker, every few seconds, so the console can say
  -- whether it is running. A stale time means the worker is not running.
  worker_seen_at timestamptz,
  worker_state text CHECK (worker_state IN ('idle','running','paused','limited','not_set_up','iam_unavailable')),
  worker_hourly_limit integer CHECK (worker_hourly_limit BETWEEN 1 AND 60)
);
INSERT INTO activation_automation_setting(singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;
-- The worker's hourly limit counts its own recorded runs.
CREATE INDEX IF NOT EXISTS operator_audit_events_action_time_idx ON operator_audit_events(action, occurred_at);

INSERT INTO schema_migrations(version) VALUES ('026_activation_automation') ON CONFLICT (version) DO NOTHING;
