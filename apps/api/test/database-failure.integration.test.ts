import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { createDatabasePool, createWorkerPool, type DatabaseFailure } from '../src/database.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { openIsolatedDatabase } from './isolated-database.js';

async function waitFor(predicate: () => boolean | Promise<boolean>, limit = 2500) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) { if (await predicate()) return; await delay(5); }
  assert.fail('Expected the owned database/process observation before its deadline');
}
async function fixture() {
  const db = await openIsolatedDatabase();
  const schema = (await db.pool.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema;
  const url = new URL(process.env.TEST_DATABASE_URL!); url.searchParams.set('options', '-c search_path=' + schema);
  const actor = { issuer: 'https://database.fixture.invalid', subject: 'owned-durable-subject', client: 'fixture-client' };
  return { ...db, url: url.href, actor };
}

const workerSource = `import { Pool } from 'pg';
import { createDatabasePool } from './src/database.ts';
import { PostgresIdentityStore } from './src/identity.ts';
const pool=process.env.DATABASE_FAILURE_FIXTURE_MODE==='raw' ? new Pool({connectionString:process.env.DATABASE_FAILURE_FIXTURE_URL,max:1}) :
  createDatabasePool(process.env.DATABASE_FAILURE_FIXTURE_URL,event=>process.send({kind:'failure',...event}));
const store=new PostgresIdentityStore(pool),actor=JSON.parse(process.env.DATABASE_FAILURE_FIXTURE_ACTOR);
const person=await store.resolve(actor),pid=(await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
process.send({kind:'ready',pid,personId:person.id});
process.on('message',async message=>{
  if(message==='stop'){await pool.end();process.exit(0);}
  if(message==='probe'){
    try{const current=await store.resolve(actor);const pid=(await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      process.send({kind:'probe',pid,personId:current.id});}catch{process.send({kind:'probe-failed'});}
  }
});`;

async function worker(mode: 'raw' | 'guarded', url: string, actor: object) {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', workerSource], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, DATABASE_FAILURE_FIXTURE_MODE: mode, DATABASE_FAILURE_FIXTURE_URL: url,
      DATABASE_FAILURE_FIXTURE_ACTOR: JSON.stringify(actor) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const messages: Array<Record<string, unknown>> = []; let stderr = '';
  child.stdout!.resume(); child.stderr!.on('data', chunk => { stderr += chunk.toString(); });
  child.on('message', value => { messages.push(value as Record<string, unknown>); });
  await waitFor(() => messages.some(value => value.kind === 'ready'), 5000);
  return { child, messages, ready: messages.find(value => value.kind === 'ready')!, unhandled: () => /Unhandled 'error' event/.test(stderr) };
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode) return;
  const exited = once(child, 'exit'); child.send('stop');
  const timer = setTimeout(() => child.kill('SIGKILL'), 2500);
  try { await exited; } finally { clearTimeout(timer); }
}

test('a real idle-backend failure crashes the old bare pool, while the guarded API worker survives and preserves identity across process restart', async () => {
  const f = await fixture();
  let baseline: Awaited<ReturnType<typeof worker>> | undefined, guarded: Awaited<ReturnType<typeof worker>> | undefined;
  let restarted: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    baseline = await worker('raw', f.url, f.actor);
    const baselineExit = once(baseline.child, 'exit');
    assert.equal((await f.pool.query('SELECT pg_terminate_backend($1) AS ended', [baseline.ready.pid])).rows[0].ended, true);
    const [code] = await baselineExit;
    assert.notEqual(code, 0); assert(baseline.unhandled(), 'The native baseline must actually reproduce its unhandled idle-client error');
    guarded = await worker('guarded', f.url, f.actor);
    assert.equal(guarded.ready.personId, baseline.ready.personId);
    assert.equal((await f.pool.query('SELECT pg_terminate_backend($1) AS ended', [guarded.ready.pid])).rows[0].ended, true);
    await waitFor(() => guarded!.messages.some(value => value.kind === 'failure' && value.phase === 'idle'));
    guarded.child.send('probe');
    await waitFor(() => guarded!.messages.some(value => value.kind === 'probe'));
    const recovered = guarded.messages.find(value => value.kind === 'probe')!;
    assert.equal(recovered.personId, baseline.ready.personId); assert.notEqual(recovered.pid, guarded.ready.pid);
    assert.equal(guarded.unhandled(), false);
    await stop(guarded.child);
    restarted = await worker('guarded', f.url, f.actor);
    assert.equal(restarted.ready.personId, baseline.ready.personId);
    assert.equal((await f.pool.query('SELECT count(*) FROM persons')).rows[0].count, '1');
    assert.equal((await f.pool.query('SELECT count(*) FROM iam_subject_links')).rows[0].count, '1');
  } finally {
    for (const item of [baseline, guarded, restarted]) if (item) await stop(item.child);
    await f.close();
  }
});

test('checked-out and actively querying backend deaths fail without uncaught events or mutation retry, then a new connection resolves the same person', async () => {
  const f = await fixture(), failures: DatabaseFailure[] = [], pool = createDatabasePool(f.url, event => { failures.push(event); });
  try {
    const person = await new PostgresIdentityStore(pool).resolve(f.actor);
    for (const querying of [false, true]) {
      const client = await pool.connect();
      try {
        const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        const pending = querying ? client.query('SELECT pg_sleep(20)').then(() => null, error => error as unknown) : null;
        if (querying) await waitFor(async () => (await f.pool.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state=\'active\' AND query LIKE \'%pg_sleep%\'', [pid])).rowCount === 1);
        assert.equal((await f.pool.query('SELECT pg_terminate_backend($1) AS ended', [pid])).rows[0].ended, true);
        if (pending) assert(await pending instanceof Error);
        else {
          await waitFor(() => failures.some(value => value.phase === 'active'));
          await assert.rejects(client.query('SELECT 1'));
        }
      } finally { client.release(); }
      assert.equal((await new PostgresIdentityStore(pool).resolve(f.actor)).id, person.id);
    }
    assert(failures.some(value => value.phase === 'active'));
    for (const failure of failures) {
      assert.deepEqual(Object.keys(failure).sort(), ['event', 'phase']);
      assert.equal(failure.event, 'database.connection_failed');
      for (const privateValue of [f.url, f.actor.subject, 'pg_sleep', 'SELECT', 'password']) assert(!JSON.stringify(failure).includes(privateValue));
    }
  } finally { await pool.end(); await f.close(); }
});

test('a genuine PostgreSQL row-lock wait is cancelled within the API deadline and its earlier transaction writes roll back', async () => {
  const f = await fixture(), failures: DatabaseFailure[] = [], pool = createDatabasePool(f.url, event => { failures.push(event); }), blocker = await f.pool.connect();
  let client: PoolClient | undefined;
  try {
    await f.pool.query('CREATE TABLE owned_pool_lock(id integer PRIMARY KEY,value integer)');
    await f.pool.query('INSERT INTO owned_pool_lock VALUES(1,0)');
    await blocker.query('BEGIN'); await blocker.query('UPDATE owned_pool_lock SET value=1 WHERE id=1');
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    client = await pool.connect(); const healthyPid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid; await client.query('BEGIN');
    await client.query('INSERT INTO owned_pool_lock VALUES(2,7)');
    const started = Date.now();
    const pending = client.query('UPDATE owned_pool_lock SET value=2 WHERE id=1').then(() => null, error => error as { code?: string });
    await waitFor(async () => (await f.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [blockerPid])).rowCount === 1);
    const error = await pending;
    assert(error && ['55P03', '57014'].includes(error.code ?? ''), 'The real server lock/statement deadline must cancel the blocked write');
    assert(Date.now() - started < 6500);
    await client.query('ROLLBACK'); client.release(); client = undefined;
    await blocker.query('ROLLBACK');
    assert.deepEqual((await pool.query('SELECT id,value FROM owned_pool_lock ORDER BY id')).rows, [{ id: 1, value: 0 }]);
    assert.equal((await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid, healthyPid);
    assert.deepEqual(failures, [], 'An ordinary cancelled SQL statement must not be reported as a dead connection');
  } finally { if (client) { await client.query('ROLLBACK').catch(() => {}); client.release(); } await blocker.query('ROLLBACK'); blocker.release(); await pool.end(); await f.close(); }
});

test('the explicit callback query path also closes a transport-timed-out backend before invoking caller recovery', async () => {
  const f = await fixture(), pool = createDatabasePool(f.url);
  let client: PoolClient | undefined, pid: number | undefined;
  try {
    client = await pool.connect(); pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    // A shorter fixture-only transport timer exercises the callback overload;
    // the preceding real six-second case proves the production default bound.
    const error = await new Promise<Error | null>(resolve => {
      client!.query({ text: 'SELECT pg_sleep(20)', query_timeout: 100 } as any, (error: Error) => resolve(error ?? null));
    });
    assert.equal(error?.message, 'Query read timeout');
    await assert.rejects(client.query('SELECT 1'));
    client.release(); client = undefined;
    assert.notEqual((await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid, pid);
  } finally {
    if (pid) await f.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1', [pid]).catch(() => {});
    if (client) client.release(true);
    await pool.end(); await f.close();
  }
});

test('ten checked-out connections bound a real queued mutation and its timed-out request never executes after a slot opens', async () => {
  const f = await fixture(), pool = createDatabasePool(f.url), held: PoolClient[] = [];
  try {
    await f.pool.query('CREATE TABLE owned_queued_write(id integer PRIMARY KEY)');
    for (let i = 0; i < 10; i++) held.push(await pool.connect());
    const start = Date.now();
    await assert.rejects(pool.query('INSERT INTO owned_queued_write VALUES(1)'));
    assert(Date.now() - start < 6500, 'A saturated API pool must reject a pending request within its connection deadline');
    held.pop()!.release();
    assert.equal((await pool.query('SELECT count(*) FROM owned_queued_write')).rows[0].count, '0');
  } finally { for (const client of held) client.release(); await pool.end(); await f.close(); }
});

test('a real client read timeout discards its uncertain checked-out transaction rather than recycling or retrying it', async () => {
  const f = await fixture(), failures: DatabaseFailure[] = [], pool = createDatabasePool(f.url, event => { failures.push(event); });
  let client: PoolClient | undefined, pid: number | undefined;
  try {
    const person = await new PostgresIdentityStore(pool).resolve(f.actor);
    await f.pool.query('CREATE TABLE owned_uncertain_write(id integer PRIMARY KEY)');
    client = await pool.connect(); pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    // Only this disposable session overrides the normal server deadline so the
    // driver's longer transport deadline is exercised against a real backend.
    await client.query('SET statement_timeout=0'); await client.query('BEGIN');
    await client.query('INSERT INTO owned_uncertain_write VALUES(1)');
    const began = Date.now();
    await assert.rejects(client.query('SELECT pg_sleep(20)'), (error: unknown) => error instanceof Error && error.message === 'Query read timeout');
    assert(Date.now() - began < 7500);
    await assert.rejects(client.query('SELECT 1'));
    client.release(); client = undefined;
    const nextPid = (await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    assert.notEqual(nextPid, pid);
    assert.equal((await new PostgresIdentityStore(pool).resolve(f.actor)).id, person.id);
    // PostgreSQL may still be observing the forced socket close during sleep.
    // Terminate only this owned fixture backend before verifying its rollback.
    await f.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1', [pid]);
    await waitFor(async () => (await f.pool.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1', [pid])).rowCount === 0);
    assert.equal((await pool.query('SELECT count(*) FROM owned_uncertain_write')).rows[0].count, '0');
    assert(failures.some(value => value.phase === 'active'));
  } finally {
    if (pid) await f.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1', [pid]).catch(() => {});
    if (client) client.release(true);
    await pool.end(); await f.close();
  }
});

test('an accepted TCP connection that never completes PostgreSQL startup has a finite API connection deadline', async () => {
  const f = await fixture(), sockets = new Set<Socket>();
  const server = createServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  const target = new URL(f.url); target.port = String(address.port);
  const pool = createDatabasePool(target.href);
  try {
    const began = Date.now();
    await assert.rejects(pool.query('SELECT 1'));
    assert(Date.now() - began < 6500, 'An unresponsive startup must not hold API requests indefinitely');
    assert(sockets.size <= 1);
  } finally {
    await pool.end(); for (const socket of sockets) socket.destroy(); server.close(); await once(server, 'close'); await f.close();
  }
});

test('a background worker survives a connection cut inside a transaction', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const db = await openIsolatedDatabase(), pool = createWorkerPool(process.env.TEST_DATABASE_URL!, 1);
  try {
    const client = await pool.connect();
    const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    await client.query('BEGIN');
    // Nothing is asked of the connection when it is cut, so only a listener can take the error.
    await db.pool.query('SELECT pg_terminate_backend($1)', [pid]);
    await delay(200);
    await assert.rejects(client.query('SELECT 1'));
    client.release(true);
    assert.notEqual((await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid, pid);
  } finally { await pool.end(); await db.close(); }
});
