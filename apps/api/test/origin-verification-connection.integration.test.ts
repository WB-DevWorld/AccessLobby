import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { proofValue } from '../src/origin-proof.js';

const fails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

/** A resolver that answers only when the test releases it, like a slow domain. */
function controlledResolver() {
  const answers = new Map<string, string[][]>();
  let started!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const lookup = async (host: string) => { started(); await gate; return answers.get(host) ?? []; };
  return { answers, lookup, entered: () => entered, release: () => release() };
}

async function fixture() {
  const database = await openIsolatedDatabase();
  // One connection models an exhausted API pool: anything held across DNS starves it.
  const single = new Pool({ ...(database.pool as unknown as { options: Record<string, unknown> }).options, max: 1 });
  single.on('error', () => { /* The schema is dropped at close. */ });
  const resolver = controlledResolver();
  const apps = new ApplicationStore(single, [], resolver.lookup);
  const owner = randomUUID();
  await database.pool.query("INSERT INTO persons(id,status) VALUES ($1,'active')", [owner]);
  const app = await apps.request(owner, { clientId: `slow-dns-${randomUUID()}`, name: 'Slow DNS fixture',
    redirectUri: 'https://slow-dns.example.test/callback', logoutUri: 'https://slow-dns.example.test/',
    visibility: 'hidden', admission: 'grant_required' });
  resolver.answers.set(app.originVerificationHost, [[app.originVerificationValue]]);
  const state = async () => (await database.pool.query<{ origin_verified_at: Date | null; events: number }>(`SELECT origin_verified_at,
    (SELECT count(*)::int FROM application_events WHERE application_id=$1 AND action='application.origin_verified') AS events
    FROM applications WHERE id=$1`, [app.id])).rows[0]!;
  return { ...database, single, resolver, apps, owner, app, state,
    close: async () => { await single.end(); await database.close(); } };
}

const within = <T>(work: Promise<T>, ms = 2000) => Promise.race([work,
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Operation waited on a connection or lock held across DNS')), ms))]);

test('origin verification holds no pooled connection, transaction or row lock while DNS is pending', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await fixture();
  let verifying: Promise<unknown> | undefined;
  try {
    verifying = f.apps.verifyOrigin(f.owner, f.app.id);
    await f.resolver.entered();
    assert.equal(f.single.totalCount - f.single.idleCount, 0, 'No connection may be checked out during the lookup');
    // The store's only pooled connection remains usable by other requests and
    // is not inside a transaction. Other test files share this database, so
    // inspect only this pool's own backend.
    const own = await within(f.single.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'));
    const state = await f.pool.query<{ state: string }>('SELECT state FROM pg_stat_activity WHERE pid=$1', [own.rows[0]!.pid]);
    assert.equal(state.rows[0]?.state, 'idle', 'The store connection may not stay in a transaction across the lookup');
    // No row lock survives the read phase.
    const other = await f.pool.connect();
    try {
      await other.query('BEGIN');
      await within(other.query('SELECT id FROM applications WHERE id=$1 FOR UPDATE NOWAIT', [f.app.id]));
    } finally { await other.query('ROLLBACK'); other.release(); }
    f.resolver.release();
    assert.deepEqual(await verifying, { applicationId: f.app.id, originVerified: true, originVerificationHost: f.app.originVerificationHost });
    const after = await f.state();
    assert.ok(after.origin_verified_at); assert.equal(after.events, 1);
  } finally { f.resolver.release(); await verifying?.catch(() => {}); await f.close(); }
});

for (const change of ['challenge', 'route', 'resubmission', 'cancellation', 'owner suspension'] as const) {
  test(`origin verification refuses to record proof after a concurrent ${change} during DNS`, { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await fixture();
    let verifying: Promise<unknown> | undefined;
    try {
      verifying = f.apps.verifyOrigin(f.owner, f.app.id).then(value => value, (error: unknown) => error);
      await f.resolver.entered();
      // The edit completes promptly because verification holds no lock during DNS.
      await within(f.pool.query(change === 'challenge'
        ? "UPDATE applications SET origin_challenge='rotated-challenge-fixture' WHERE id=$1"
        : change === 'route' ? "UPDATE applications SET redirect_uri='https://slow-dns.example.test/other-callback' WHERE id=$1"
        : change === 'resubmission' ? 'UPDATE applications SET lifecycle_revision=lifecycle_revision+1 WHERE id=$1'
        : change === 'cancellation' ? "UPDATE applications SET status='cancelled' WHERE id=$1"
        : "UPDATE persons SET status='suspended' WHERE id=(SELECT owner_person_id FROM applications WHERE id=$1)", [f.app.id]));
      f.resolver.release();
      const result = await verifying;
      const expected = change === 'owner suspension' ? fails(403, 'application_owner_unavailable') : fails(409, 'application_verification_unavailable');
      assert(expected(result), `${change}: ${String(result)}`);
      assert.deepEqual(await f.state(), { origin_verified_at: null, events: 0 });
    } finally { f.resolver.release(); await verifying; await f.close(); }
  });
}

test('a DNS failure or absent proof records nothing and releases every connection', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await fixture();
  try {
    f.resolver.answers.set(f.app.originVerificationHost, [[proofValue('different-challenge')]]);
    f.resolver.release();
    await assert.rejects(f.apps.verifyOrigin(f.owner, f.app.id), fails(409, 'origin_proof_missing'));
    const failing = new ApplicationStore(f.single, [], async () => { throw Object.assign(new Error('SERVFAIL'), { code: 'ESERVFAIL' }); });
    await assert.rejects(failing.verifyOrigin(f.owner, f.app.id), fails(503, 'origin_verification_unavailable'));
    assert.equal(f.single.totalCount - f.single.idleCount, 0);
    assert.deepEqual(await f.state(), { origin_verified_at: null, events: 0 });
  } finally { await f.close(); }
});
