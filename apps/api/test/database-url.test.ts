import assert from 'node:assert/strict';
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { databaseUrl, newRuntimePassword, storedRuntimePassword, storeRuntimeUrl } from '../src/database-url.js';

const directory = (t: TestContext) => {
  const path = mkdtempSync(join(tmpdir(), 'accesslobby-database-url-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
};

test('the connection comes from DATABASE_URL first, then from the file the migration job wrote', t => {
  const path = join(directory(t), 'api-url');
  storeRuntimeUrl(path, 'postgres://owner:secret@identity-db:5432/accesslobby', 'accesslobby_api', 'a'.repeat(64));
  assert.equal(databaseUrl({ DATABASE_URL: '', DATABASE_URL_FILE: path }),
    `postgres://accesslobby_api:${'a'.repeat(64)}@identity-db:5432/accesslobby`);
  assert.equal(databaseUrl({ DATABASE_URL: 'postgres://override', DATABASE_URL_FILE: path }), 'postgres://override');
  assert.equal(databaseUrl({}), undefined);
  const stored = openSync(path, 'r');
  try {
    assert.equal(fstatSync(stored).mode & 0o777, 0o600);
    assert(!readFileSync(stored, 'utf8').includes('secret'));
  } finally { closeSync(stored); }
  assert.throws(() => databaseUrl({ DATABASE_URL_FILE: join(path, 'missing') }));
  const damaged = join(directory(t), 'damaged');
  writeFileSync(damaged, 'not a url');
  assert.throws(() => databaseUrl({ DATABASE_URL_FILE: damaged }), /invalid_database_url_file/);
});

test('a stored password is reused only for its own role and shape', t => {
  const path = join(directory(t), 'api-url');
  assert.equal(storedRuntimePassword(path, 'accesslobby_api'), null);
  const password = newRuntimePassword();
  assert.match(password, /^[0-9a-f]{64}$/);
  storeRuntimeUrl(path, 'postgres://owner:secret@identity-db/accesslobby', 'accesslobby_api', password);
  assert.equal(storedRuntimePassword(path, 'accesslobby_api'), password);
  assert.equal(storedRuntimePassword(path, 'other_role'), null);
  writeFileSync(path, 'postgres://accesslobby_api:short@identity-db/accesslobby');
  assert.equal(storedRuntimePassword(path, 'accesslobby_api'), null);
});
