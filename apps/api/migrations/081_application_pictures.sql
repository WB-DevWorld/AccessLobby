-- DIR-005: what an app's page in the public directory shows besides words. The
-- owner picks one category from the list in src/application-categories.ts and
-- adds up to four pictures. The bytes stay here, so a page never loads them from
-- another site. They are public only while the app itself is. Additive only.
ALTER TABLE application_directory_entries ADD COLUMN IF NOT EXISTS category text
  CHECK (category IS NULL OR category ~ '^[a-z]{2,30}$');
CREATE INDEX IF NOT EXISTS application_directory_entries_category_idx
  ON application_directory_entries(category) WHERE listed AND category IS NOT NULL;

CREATE TABLE IF NOT EXISTS application_pictures (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg')),
  image bytea NOT NULL CHECK (octet_length(image) BETWEEN 57 AND 262144),
  width integer NOT NULL CHECK (width BETWEEN 320 AND 2048),
  height integer NOT NULL CHECK (height BETWEEN 320 AND 2048),
  -- Read aloud to people who cannot see the picture.
  description text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 280),
  added_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS application_pictures_application_idx ON application_pictures(application_id, added_at, id);

-- An operator's decision about one app's pictures. No row means allowed.
CREATE TABLE IF NOT EXISTS application_picture_decisions (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  blocked boolean NOT NULL,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  changed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO schema_migrations(version) VALUES ('081_application_pictures') ON CONFLICT (version) DO NOTHING;
