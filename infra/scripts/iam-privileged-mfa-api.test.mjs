/** Real PostgreSQL isolation/cleanup tests only; these do not prove native MFA. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { qualificationDatabaseUrl, createOwnedPostgres, stopOwnedApi } from './iam-privileged-mfa-api.mjs';

const repository = resolve(new URL('../..', import.meta.url).pathname);
const { Pool, Client } = createRequire(resolve(repository, 'apps/api/package.json'))('pg');

test('native API qualification accepts only an explicit loopback CI lifecycle database', () => {
  assert.equal(qualificationDatabaseUrl('postgresql://fixture:private@127.0.0.1:5432/accesslobby_iam_lifecycle').pathname, '/accesslobby_iam_lifecycle');
  for (const source of [undefined, '', 'postgresql://fixture:private@public.example/accesslobby_iam_lifecycle',
    'postgresql://fixture:private@127.0.0.1/accesslobby', 'https://127.0.0.1/accesslobby_iam_lifecycle',
    ...['host=public.example', 'user=another_role', 'password=another_password', 'port=6543', 'sslmode=disable',
      'ssl=true', 'options=-c%20search_path=public'].map(query => 'postgresql://fixture:private@127.0.0.1/accesslobby_iam_lifecycle?' + query)]) {
    assert.throws(() => qualificationDatabaseUrl(source));
  }
  // Actual installed-driver semantics establish why URL.hostname alone is
  // insufficient. Construction reads connection parameters without connecting.
  const parsed = new Client({ connectionString: 'postgresql://fixture:private@127.0.0.1/accesslobby_iam_lifecycle?host=public.example&user=another_role&password=another_password&port=6543' }).connectionParameters;
  assert.equal(parsed.host, 'public.example'); assert.equal(parsed.user, 'another_role');
  assert.equal(parsed.password, 'another_password'); assert.equal(parsed.port, 6543);
});

test('required native API qualification cannot fall back to an IAM-only pass when its database is absent or switch malformed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'al-mfa-required-'));
  const env = { ...process.env, CI: 'true', GITHUB_ACTIONS: 'true', IAM_MFA_OUTPUT: directory };
  delete env.IAM_MFA_API_DATABASE_URL;
  try {
    for (const required of ['true', 'yes']) {
      const result = await promisify(execFile)(process.execPath, ['infra/scripts/iam-privileged-mfa-smoke.mjs'],
        { cwd: repository, env: { ...env, IAM_MFA_API_REQUIRED: required }, timeout: 10000 }).then(() => null, error => error);
      assert.equal(result?.code, 1);
      assert.match(result.stdout, /_FAIL:prerequisites/);
      const report = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8'));
      assert.equal(report.passed, false); assert.equal(report.applicationApiPolicyTested, false);
      assert.equal(report.cleanup, 'no_engine_created');
      assert.equal(report.failure.phase, 'prerequisites');
      if (required === 'true') assert.equal(report.scope, 'isolated_iam_and_compiled_api');
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('owned API cleanup confirms exit even when a real child refuses graceful termination', { timeout: 10000 }, async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.stdout.write('ready');setInterval(()=>{},1000)"],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(child.stdout, 'data');
    await stopOwnedApi(child);
    assert.equal(child.signalCode, 'SIGKILL');
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
  }
});

test('actual pinned PostgreSQL application login is restricted to its owned schema, survives options loss and cleans exact owned resources', async () => {
  assert(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL required; missing PostgreSQL is not a skipped MFA pass');
  const source = new URL(process.env.TEST_DATABASE_URL);
  const expectedDatabase = decodeURIComponent(source.pathname.slice(1));
  const admin = new Pool({ connectionString: source.href, max: 1 });
  admin.on('error', () => {});
  let isolated, fallback;
  try {
    isolated = await createOwnedPostgres({ source: source.href, apiRoot: repository, expectedDatabase });
    const current = (await isolated.pool.query(`SELECT current_user AS name,current_schema() AS schema,
      has_schema_privilege(current_user,'public','CREATE') AS public_create`)).rows[0];
    assert.equal(current.name, isolated.role); assert.equal(current.schema, isolated.schema); assert.equal(current.public_create, false);
    const role = (await admin.query('SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=$1', [isolated.role])).rows[0];
    assert(Object.values(role).every(value => value === false));
    await isolated.pool.query('CREATE TABLE owned_control(value text NOT NULL)');
    await isolated.pool.query("INSERT INTO owned_control(value) VALUES('owned disposable control')");
    const withoutOptions = new URL(isolated.databaseUrl); withoutOptions.searchParams.delete('options');
    fallback = new Pool({ connectionString: withoutOptions.href, max: 1 }); fallback.on('error', () => {});
    assert.equal((await fallback.query('SELECT current_schema() AS name')).rows[0].name, isolated.schema);
    assert.equal((await fallback.query('SELECT count(*)::int AS count FROM owned_control')).rows[0].count, 1);
    await fallback.end(); fallback = undefined;
    await isolated.close();
    assert.equal((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [isolated.schema])).rowCount, 0);
    assert.equal((await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [isolated.role])).rowCount, 0);
  } finally {
    if (fallback) await fallback.end();
    if (isolated) await isolated.close();
    await admin.end();
  }
});
