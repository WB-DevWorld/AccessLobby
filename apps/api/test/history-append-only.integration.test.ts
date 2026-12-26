import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { applyMigrations, loadMigrationManifest } from '../src/migration-runner.js';

const enabled = { skip: !process.env.TEST_DATABASE_URL };
const manifest = loadMigrationManifest();
const tables = ['operator_audit_events', 'application_events', 'organization_events'] as const;

async function schema() {
  const name = 'alhistory_' + randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
  await admin.query('CREATE SCHEMA ' + name);
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2, options: '-c search_path=' + name });
  pool.on('error', () => {});
  return { pool, close: async () => { await pool.end(); await admin.query('DROP SCHEMA ' + name + ' CASCADE'); await admin.end(); } };
}

async function seed(pool: Pool) {
  const person = randomUUID(), org = randomUUID(), app = randomUUID();
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
  await pool.query('INSERT INTO organizations(id,name,created_by) VALUES($1,$2,$3)', [org, 'History fixture', person]);
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge)
    VALUES($1,$2,'History fixture',$3,'https://history.example.test/callback','https://history.example.test/','hidden','grant_required','fixture-proof')`,
  [app, 'history-' + randomBytes(4).toString('hex'), person]);
  await pool.query("INSERT INTO organization_events(organization_id,actor_person_id,action) VALUES($1,$2,'organization.created')", [org, person]);
  await pool.query("INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,'application.requested')", [app, person]);
  await pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
    VALUES(NULL,'application.suspended','application',$1,'history-fixture')`, [app]);
}

const snapshot = async (pool: Pool) => Promise.all(tables.map(async table =>
  (await pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows));

test('upgrading over existing history makes operator, application and organization events append-only', enabled, async () => {
  const f = await schema();
  try {
    // Install the schema without the two files that guard history, record some, then upgrade.
    await applyMigrations(f.pool, manifest.filter(row => !/^(018|092)_/.test(row.name)));
    await seed(f.pool);
    // Before 018 the previous schema permitted rewriting history.
    await f.pool.query("UPDATE operator_audit_events SET reference='rewritten-before' WHERE reference='history-fixture'");
    await f.pool.query("UPDATE operator_audit_events SET reference='history-fixture' WHERE reference='rewritten-before'");
    const before = await snapshot(f.pool);
    await applyMigrations(f.pool, manifest);
    assert.deepEqual(await snapshot(f.pool), before, 'The upgrade keeps every existing history row');
    for (const table of tables) {
      await assert.rejects(f.pool.query(`UPDATE ${table} SET action=action`), /append-only/, `${table} update`);
      await assert.rejects(f.pool.query(`DELETE FROM ${table}`), /append-only/, `${table} delete`);
      await assert.rejects(f.pool.query(`TRUNCATE ${table}`), /append-only/, `${table} truncate`);
    }
    assert.deepEqual(await snapshot(f.pool), before);
    // Appending and the row lock used by authentication invalidation still work.
    await f.pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES(NULL,'person.authentication_invalidated','person',$1,'history-append')`, [randomUUID()]);
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      assert.equal((await db.query(`SELECT target_id FROM operator_audit_events
        WHERE action='person.authentication_invalidated' AND target_type='person' AND reference='history-append' FOR SHARE`)).rowCount, 1);
      await db.query('COMMIT');
    } finally { db.release(); }
  } finally { await f.close(); }
});

test('migration 018 reruns without duplicating triggers or indexes and adds the bounded history indexes', enabled, async () => {
  const f = await schema();
  try {
    await applyMigrations(f.pool, manifest);
    const objects = async () => ({
      triggers: (await f.pool.query(`SELECT c.relname,t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        WHERE c.relnamespace=current_schema()::regnamespace AND NOT t.tgisinternal AND c.relname=ANY($1) ORDER BY 1,2`, [tables])).rows,
      indexes: (await f.pool.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=current_schema() AND tablename=ANY($1)
        ORDER BY indexname`, [tables])).rows,
      ledger: (await f.pool.query("SELECT version,applied_at FROM schema_migrations WHERE version='018_append_only_history'")).rows,
    });
    const first = await objects();
    await applyMigrations(f.pool, manifest); await applyMigrations(f.pool, manifest);
    assert.deepEqual(await objects(), first);
    assert.equal(first.triggers.length, 6);
    assert.equal(first.ledger.length, 1);
    const names = first.indexes.map(row => row.indexname);
    for (const name of ['operator_audit_events_actor_idx', 'operator_audit_events_target_idx', 'operator_audit_events_action_reference_idx',
      'organization_events_organization_idx', 'application_events_application_idx']) assert(names.includes(name), name);
    // The target index serves the audit filter's lower(target_id) predicate.
    assert.match(first.indexes.find(row => row.indexname === 'operator_audit_events_target_idx')!.indexdef, /lower\(target_id\)/);
  } finally { await f.close(); }
});
