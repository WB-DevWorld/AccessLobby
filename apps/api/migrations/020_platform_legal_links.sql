-- Platform legal links: where the privacy notice and terms of service are
-- hosted, and the text shown for each link. Additive only. No row exists until
-- an application operator saves a value; readers then fall back to the
-- documents in the public repository (docs/legal/). Every change is audited in
-- operator_audit_events by the API in the same transaction. No sequence is
-- created, so earlier data and sequence snapshots are unchanged.
CREATE TABLE IF NOT EXISTS platform_legal_links (
  document text PRIMARY KEY CHECK (document IN ('privacy', 'terms')),
  url text CHECK (url IS NULL OR (char_length(url) BETWEEN 12 AND 2048 AND url ~ '^https://[^[:space:]]+$')),
  anchor_text text CHECK (anchor_text IS NULL OR (
    char_length(anchor_text) BETWEEN 2 AND 80 AND anchor_text = btrim(anchor_text) AND
    anchor_text !~ '[\x01-\x1f\x7f-\x9f<>]')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$')
);

INSERT INTO schema_migrations(version) VALUES ('020_platform_legal_links') ON CONFLICT (version) DO NOTHING;
