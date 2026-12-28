import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Pool } from 'pg';
import { applyMigrations, loadMigrationManifest, migrationManifestDigest, migrationSource, replaySql } from '../src/migration-runner.js';

const enabled = Boolean(process.env.TEST_DATABASE_URL);
const manifest = loadMigrationManifest();
async function fixture() {
  const schema = 'almigrate_' + randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2 });
  const pools: Pool[] = [];
  await admin.query('CREATE SCHEMA ' + schema);
  const pool = () => {
    const next = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1, options: '-c search_path=' + schema });
    next.on('error', () => {}); pools.push(next); return next;
  };
  return { schema, admin, pool, close: async () => {
    for (const entry of pools) await entry.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end();
  } };
}
async function waiting(admin: Pool, pid: number, kind: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = (await admin.query<{ wait_event_type: string; wait_event: string }>(
      'SELECT wait_event_type,wait_event FROM pg_stat_activity WHERE pid=$1', [pid])).rows[0];
    if (row?.wait_event_type === 'Lock' && row.wait_event === kind) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Expected the owned migration backend to wait on the specified PostgreSQL lock');
}
const backend = async (pool: Pool) => (await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;

test('reviewed manifest hashes exact SQL bytes and excludes reserved migrations', () => {
  assert(manifest.length >= 20);
  for (const row of manifest) {
    assert.equal(row.sha256, createHash('sha256').update(readFileSync(new URL('../migrations/' + row.name, import.meta.url))).digest('hex'));
    assert(!/^(007|008)_/.test(row.name));
  }
  assert.match(migrationManifestDigest(manifest), /^[a-f0-9]{64}$/);
});

test('no file sets a named rule again that a later file changed', () => {
  // Existing rows may use what the later file allows, and then every install fails (REL-007).
  const recorded = new Set(manifest.map(row => row.version)), rules = new Map<string, string>(), found: string[] = [];
  for (const row of manifest) {
    for (const [, name, rule] of replaySql(row, manifest, recorded).matchAll(/ADD CONSTRAINT (\w+)\s+([^;]+);/g)) {
      const text = rule!.replace(/\s+/g, ' ');
      if (rules.has(name!) && rules.get(name!) !== text) found.push(row.name + ' ' + name);
      rules.set(name!, text);
    }
  }
  assert(rules.has('account_security_events_action_check'));
  assert.deepEqual(found, []);
});

test('the files run again after someone signed out their other devices', { skip: !enabled }, async () => {
  const f = await fixture(), pool = f.pool(), person = randomUUID();
  try {
    await applyMigrations(pool, manifest);
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
    await pool.query("INSERT INTO account_security_events(person_id,action,client_id,handle,receipt_count) VALUES($1,'other_devices_signed_out','accesslobby-web',gen_random_uuid(),0)", [person]);
    await applyMigrations(pool, manifest);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM account_security_events')).rows[0].count, 1);
    await assert.rejects(pool.query("INSERT INTO account_security_events(person_id,action,client_id,handle,receipt_count) VALUES($1,'unknown','accesslobby-web',gen_random_uuid(),0)", [person]), { code: '23514' });
  } finally { await f.close(); }
});

test('real full manifest reruns preserve original ledger timestamps and durable identity/history', { skip: !enabled }, async () => {
  const f = await fixture(), pool = f.pool(), person = randomUUID();
  try {
    await applyMigrations(pool, manifest);
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
    await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://local.example.test','synthetic-local-migration-subject',$1)", [person]);
    await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'support_reader','migration-rehearsal')", [person]);
    await pool.query("INSERT INTO account_security_events(person_id,action,client_id,handle,receipt_count) VALUES($1,'app_session_ended','accesslobby-web',gen_random_uuid(),1)", [person]);
    const before = (await pool.query('SELECT version,applied_at FROM schema_migrations ORDER BY version')).rows;
    await applyMigrations(pool, manifest); await applyMigrations(pool, manifest);
    assert.deepEqual((await pool.query('SELECT version,applied_at FROM schema_migrations ORDER BY version')).rows, before);
    assert.equal((await pool.query('SELECT id FROM persons')).rows[0].id, person);
    for (const table of ['iam_subject_links', 'platform_operator_roles', 'account_security_events']) assert.equal((await pool.query('SELECT count(*)::int AS count FROM ' + table)).rows[0].count, 1);
  } finally { await f.close(); }
});

test('the files run again, and those of the previous release too, over a live test app and removed history', { skip: !enabled }, async () => {
  const f = await fixture(), pool = f.pool(), person = randomUUID();
  // What going back to the release before these did: its files, on this data.
  const added = /^(084|086|087|088|089|090|091|092|094)_/, previous = manifest.filter(row => !added.test(row.name) && row.name < '093');
  try {
    await applyMigrations(pool, manifest);
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,test_only,status,trust_class,activated_at,origin_verified_at)
      VALUES(gen_random_uuid(),'test-0123456789abcdef','Orders (test)',$1,'http://localhost:3000/cb','http://localhost:3000/','hidden','grant_required',$2,true,'active','first_party',now(),now())`, [person, 'c'.repeat(43)]);
    await pool.query("INSERT INTO application_events(application_id,action,occurred_at) SELECT id,'application.requested',at FROM applications,unnest(ARRAY[now()-interval '9 years',now()]) at");
    await pool.query('INSERT INTO history_period(years) VALUES(7)');
    assert.equal((await pool.query('SELECT remove_old_history(100) AS gone')).rows[0].gone, 1);
    for (const files of [manifest, previous, manifest]) await applyMigrations(pool, files);
    assert.deepEqual((await pool.query('SELECT client_id,status,test_only FROM applications')).rows, [{ client_id: 'test-0123456789abcdef', status: 'active', test_only: true }]);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM application_events')).rows[0].count, 1);
  } finally { await f.close(); }
});

test('middle-of-manifest SQL failure rolls back schema and ledger together and permits a full retry', { skip: !enabled }, async () => {
  const f = await fixture(), pool = f.pool();
  try {
    await pool.query('CREATE TABLE owned_survivor(value integer PRIMARY KEY)'); await pool.query('INSERT INTO owned_survivor VALUES(7)');
    const broken = manifest.map((row, index) => index === 8 ? migrationSource(row.name, row.sql + '\nSELECT migration_rehearsal_missing_function();') : row);
    await assert.rejects(applyMigrations(pool, broken), (error: any) => error.code === '42883');
    assert.equal((await pool.query("SELECT to_regclass('schema_migrations') AS ledger,to_regclass('persons') AS people")).rows[0].ledger, null);
    assert.equal((await pool.query("SELECT to_regclass('persons') AS people")).rows[0].people, null);
    assert.equal((await pool.query('SELECT value FROM owned_survivor')).rows[0].value, 7);
    await applyMigrations(pool, manifest);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, manifest.length);
  } finally { await f.close(); }
});

test('native blocked migration serializes competing runners before DDL and lock timeout leaves a retryable clean transaction', { skip: !enabled }, async () => {
  const f = await fixture(), first = f.pool(), second = f.pool(), timed = f.pool(), control = f.pool();
  let release: (() => Promise<void>) | undefined;
  try {
    await control.query('CREATE TABLE owned_migration_gate(value integer)');
    const firstPid = await backend(first), secondPid = await backend(second);
    const blocker = await control.connect(); await blocker.query('BEGIN'); await blocker.query('LOCK owned_migration_gate IN ACCESS EXCLUSIVE MODE');
    release = async () => { await blocker.query('ROLLBACK'); blocker.release(); release = undefined; };
    const gated = manifest.map((row, index) => index === 0 ? migrationSource(row.name, row.sql + '\nSELECT * FROM owned_migration_gate;') : row);
    const firstRun = applyMigrations(first, gated); void firstRun.catch(() => {});
    await waiting(f.admin, firstPid, 'relation');
    const secondRun = applyMigrations(second, manifest); void secondRun.catch(() => {});
    await waiting(f.admin, secondPid, 'advisory');
    assert((await f.admin.query<{ blockers: number[] }>('SELECT pg_blocking_pids($1) AS blockers', [secondPid])).rows[0]!.blockers.includes(firstPid));
    await assert.rejects(applyMigrations(timed, manifest, { lockTimeoutMs: 50 }), (error: any) => error.code === '55P03');
    assert.equal((await timed.query('SELECT 1 AS usable')).rows[0].usable, 1);
    await release(); await Promise.all([firstRun, secondRun]);
    await applyMigrations(timed, manifest);
    assert.equal((await timed.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, manifest.length);
  } finally { await release?.(); await f.close(); }
});

test('terminating only the owned in-flight migration backend rolls back DDL and releases its transaction lock', { skip: !enabled }, async () => {
  const f = await fixture(), migrating = f.pool(), control = f.pool();
  let release: (() => Promise<void>) | undefined;
  try {
    await control.query('CREATE TABLE owned_migration_gate(value integer)');
    const pid = await backend(migrating);
    const blocker = await control.connect(); await blocker.query('BEGIN'); await blocker.query('LOCK owned_migration_gate IN ACCESS EXCLUSIVE MODE');
    release = async () => { await blocker.query('ROLLBACK'); blocker.release(); release = undefined; };
    const gated = manifest.map((row, index) => index === 0 ? migrationSource(row.name, row.sql + '\nSELECT * FROM owned_migration_gate;') : row);
    const run = applyMigrations(migrating, gated).then(() => false, () => true);
    await waiting(f.admin, pid, 'relation');
    assert.equal((await f.admin.query('SELECT pg_terminate_backend($1) AS stopped', [pid])).rows[0].stopped, true);
    assert.equal(await run, true); await release();
    assert.equal((await control.query("SELECT to_regclass('schema_migrations') AS ledger")).rows[0].ledger, null);
    await applyMigrations(migrating, manifest);
    assert.equal((await migrating.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, manifest.length);
  } finally { await release?.(); await f.close(); }
});
