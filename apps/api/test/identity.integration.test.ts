import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { Pool } from 'pg';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AuthenticatedSubject } from '../src/auth.js';

test('durable mapping is stable, concurrent-safe and issuer-specific', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const store = new PostgresIdentityStore(pool);
    const subject = `test-${crypto.randomUUID()}`;
    const actor = { issuer: 'https://one.example/realms/test', subject, client: 'pilot' };
    const results = await Promise.all(Array.from({ length: 8 }, () => store.resolve(actor)));
    assert.equal(new Set(results.map(person => person.id)).size, 1);
    assert.equal((await store.resolve(actor)).id, results[0]!.id);
    assert.notEqual((await store.resolve({ ...actor, issuer: 'https://two.example/realms/test' })).id, results[0]!.id);
    const count = await pool.query<{ count: string }>('SELECT count(*) FROM iam_subject_links WHERE issuer=$1 AND subject=$2', [actor.issuer, subject]);
    assert.equal(Number(count.rows[0]!.count), 1);
  } finally { await close(); }
});

test('durable identity survives independent pools and an application process restart without email/contact merging', async () => {
  const f = await openIsolatedDatabase();
  const schema = (await f.pool.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema;
  const pools = Array.from({ length: 3 }, () => new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 3, options: `-c search_path=${schema}` }));
  try {
    const actor = { issuer: 'https://identity.fixture.invalid/realm/one', subject: 'durable-subject', client: 'fixture-client',
      email: 'initial-contact@example.test', name: 'Untrusted contact label', email_verified: true };
    const resolved = await Promise.all(pools.flatMap(pool => Array.from({ length: 6 }, () => new PostgresIdentityStore(pool).resolve(actor))));
    const id = resolved[0]!.id;
    assert.equal(new Set(resolved.map(person => person.id)).size, 1);
    for (const pool of pools) await pool.end();
    const changedContact = { ...actor, email: 'new-contact@example.test', name: 'Changed contact label', email_verified: false };
    assert.equal((await new PostgresIdentityStore(f.pool).resolve(changedContact)).id, id);
    const restarted = await new Promise<{ id: string; status: string }>((resolve, reject) => {
      const source = `import { Pool } from 'pg'; import { PostgresIdentityStore } from './src/identity.ts';
        const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+process.env.IDENTITY_FIXTURE_SCHEMA});
        try{console.log(JSON.stringify(await new PostgresIdentityStore(pool).resolve(JSON.parse(process.env.IDENTITY_FIXTURE_ACTOR))))}finally{await pool.end()}`;
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: { ...process.env, IDENTITY_FIXTURE_SCHEMA: schema, IDENTITY_FIXTURE_ACTOR: JSON.stringify(changedContact) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk.toString(); });
      child.on('error', reject);
      child.on('close', code => {
        if (code !== 0) reject(new Error('The independent fixture process failed'));
        else { try { resolve(JSON.parse(output)); } catch { reject(new Error('Invalid fixture-process response')); } }
      });
    });
    assert.deepEqual(restarted, { id, status: 'active' });
    const others = await Promise.all([
      new PostgresIdentityStore(f.pool).resolve({ ...actor, subject: 'different-subject' }),
      new PostgresIdentityStore(f.pool).resolve({ ...actor, issuer: 'https://identity.fixture.invalid/realm/two' }),
      new PostgresIdentityStore(f.pool).resolve({ ...actor, subject: 'DURABLE-SUBJECT' }),
    ]);
    assert.equal(new Set([id, ...others.map(person => person.id)]).size, 4);
    assert.equal((await f.pool.query('SELECT count(*) FROM persons')).rows[0].count, '4');
    assert.equal((await f.pool.query('SELECT count(*) FROM iam_subject_links')).rows[0].count, '4');
    assert(!JSON.stringify(restarted).includes('contact'));
  } finally {
    await Promise.all(pools.map(pool => pool.ended ? Promise.resolve() : pool.end()));
    await f.close();
  }
});

test('a failed first mapping leaves no orphan person and a safe retry creates one durable mapping', async () => {
  const f = await openIsolatedDatabase();
  try {
    const actor: AuthenticatedSubject = { issuer: 'https://identity.fixture.invalid', subject: 'rollback-subject', client: 'fixture-client' };
    await f.pool.query("ALTER TABLE iam_subject_links ADD CONSTRAINT fixture_reject_mapping CHECK(subject <> 'rollback-subject')");
    await assert.rejects(new PostgresIdentityStore(f.pool).resolve(actor), (error: unknown) => (error as { code?: string }).code === '23514');
    assert.equal((await f.pool.query('SELECT count(*) FROM persons')).rows[0].count, '0');
    assert.equal((await f.pool.query('SELECT count(*) FROM iam_subject_links')).rows[0].count, '0');
    await f.pool.query('ALTER TABLE iam_subject_links DROP CONSTRAINT fixture_reject_mapping');
    const first = await new PostgresIdentityStore(f.pool).resolve(actor);
    assert.equal((await new PostgresIdentityStore(f.pool).resolve(actor)).id, first.id);
    assert.equal((await f.pool.query('SELECT count(*) FROM persons')).rows[0].count, '1');
  } finally { await f.close(); }
});

test('blocked first-login mapping has a finite database deadline, rolls back and permits retry', async () => {
  const f = await openIsolatedDatabase(), blocker = await f.pool.connect();
  try {
    const actor: AuthenticatedSubject = { issuer: 'https://identity.fixture.invalid', subject: 'blocked-subject', client: 'fixture-client' };
    await blocker.query('BEGIN');
    await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([actor.issuer, actor.subject])]);
    const start = Date.now();
    await assert.rejects(new PostgresIdentityStore(f.pool).resolve(actor), (error: unknown) => (error as { code?: string }).code === '57014');
    assert(Date.now() - start < 7000, 'Mapping must fail within its bounded database deadline');
    assert.equal((await f.pool.query('SELECT count(*) FROM persons')).rows[0].count, '0');
    assert.equal((await f.pool.query('SELECT count(*) FROM iam_subject_links')).rows[0].count, '0');
    await blocker.query('COMMIT');
    const person = await new PostgresIdentityStore(f.pool).resolve(actor);
    assert.equal((await new PostgresIdentityStore(f.pool).resolve(actor)).id, person.id);
    assert.equal((await f.pool.query('SELECT count(*) FROM persons')).rows[0].count, '1');
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});
