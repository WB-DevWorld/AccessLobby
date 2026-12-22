-- DEV-004. Where people get help with one app, set by the people who manage it.
-- Shown publicly on AccessLobby's help page for that app, which sign-in pages link to.
CREATE TABLE IF NOT EXISTS application_support_contacts (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  url text CHECK (url IS NULL OR (char_length(url) BETWEEN 12 AND 2048 AND url ~ '^(https://[^[:space:]]+|mailto:[^[:space:]?#]+)$')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO schema_migrations(version) VALUES ('059_application_support_contacts') ON CONFLICT (version) DO NOTHING;
