-- INS-003: how often a listed app or organization was shown and opened in the
-- directory, as one total for each day (UTC). It never holds a person, a
-- session, an address, a device or the words of a search. subject_id is the
-- app's ID, or the organization's public directory ID. Additive only.
CREATE TABLE IF NOT EXISTS directory_daily_counts (
  kind text NOT NULL CHECK (kind IN ('app', 'organization')),
  subject_id uuid NOT NULL,
  day date NOT NULL,
  browsed bigint NOT NULL DEFAULT 0 CHECK (browsed >= 0),
  found bigint NOT NULL DEFAULT 0 CHECK (found >= 0),
  opened bigint NOT NULL DEFAULT 0 CHECK (opened >= 0),
  PRIMARY KEY (kind, subject_id, day)
);
-- For the first counted day and for removing old days.
CREATE INDEX IF NOT EXISTS directory_daily_counts_day_idx ON directory_daily_counts(day);

INSERT INTO schema_migrations(version) VALUES ('069_directory_counts') ON CONFLICT (version) DO NOTHING;
