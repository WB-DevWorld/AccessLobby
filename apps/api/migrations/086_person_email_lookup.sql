-- PPL-001: an operator who already knows an email address can find its account.
-- Addresses stay in the sign-in service. Here is only a keyed fingerprint of
-- the verified address in the person's own signed token, written when they sign
-- in. It cannot be read back, but someone holding this whole database could
-- test a guessed address against it. Expand-only: the previous release ignores both tables.
CREATE TABLE IF NOT EXISTS person_email_lookup_key (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  key bytea NOT NULL CHECK (octet_length(key) = 32)
);
INSERT INTO person_email_lookup_key(key)
  VALUES (sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')))
  ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS person_email_lookups (
  person_id uuid PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
  -- One account per address: the newest sign-in with a verified address holds it.
  fingerprint text NOT NULL UNIQUE CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO schema_migrations(version) VALUES ('086_person_email_lookup') ON CONFLICT (version) DO NOTHING;
