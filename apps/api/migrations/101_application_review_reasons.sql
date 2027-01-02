-- REV-001: why a review said no, so that the owner knows what to change. One
-- fixed code, never free text, so nothing personal or unkind is stored or
-- shown. Earlier decisions keep no reason. Expand-only: the previous release
-- ignores the column and keeps writing decisions without it.
ALTER TABLE application_reviews ADD COLUMN IF NOT EXISTS reason text
  CHECK (reason IS NULL OR decision='rejected' AND reason IN
    ('address_wrong','description_unclear','could_not_try','outside_company','already_connected','other'));

INSERT INTO schema_migrations(version) VALUES ('101_application_review_reasons') ON CONFLICT (version) DO NOTHING;
