-- The platform support contact: where people get help with their AccessLobby
-- account (an https page or a mailto: address). Stored as one more row of
-- platform_legal_links (document 'support'), set by an application operator at
-- /admin/legal and audited like the legal links. Expand only: earlier releases
-- read only the 'privacy' and 'terms' rows and ignore this one.
ALTER TABLE platform_legal_links DROP CONSTRAINT IF EXISTS platform_legal_links_document_check;
ALTER TABLE platform_legal_links ADD CONSTRAINT platform_legal_links_document_check
  CHECK (document IN ('privacy', 'terms', 'support'));
ALTER TABLE platform_legal_links DROP CONSTRAINT IF EXISTS platform_legal_links_url_check;
ALTER TABLE platform_legal_links ADD CONSTRAINT platform_legal_links_url_check CHECK (url IS NULL OR (
  char_length(url) BETWEEN 12 AND 2048 AND (url ~ '^https://[^[:space:]]+$' OR (document = 'support' AND url ~ '^mailto:[^[:space:]?#]+$'))));

INSERT INTO schema_migrations(version) VALUES ('026_platform_support_contact') ON CONFLICT (version) DO NOTHING;
