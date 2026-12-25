import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { test } from 'node:test';
import { createDatabasePool } from '../src/database.js';
import { OrganizationAccessCheck } from '../src/organization-access.js';
import { companyAccessFixture } from './company-access-fixture.js';

/** A line to the database that can go silent: it stays connected and passes nothing on, as with a stopped server or a lost network. */
async function openLine(target: URL) {
  let silent = false;
  const sockets = new Set<Socket>();
  const server = createServer(client => {
    const upstream = connect(Number(target.port || 5432), target.hostname);
    for (const [from, to] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(from);
      from.on('data', data => { if (!silent) to.write(data); });
      from.on('error', () => {}); from.on('close', () => { sockets.delete(from); to.destroy(); });
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target); url.hostname = '127.0.0.1'; url.port = String((server.address() as AddressInfo).port);
  return { url: url.href, silence: (value: boolean) => { silent = value; },
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}

/** The access check as the API runs it: its own pool with its own time limits, and one person who may write. */
async function fixture() {
  const f = await companyAccessFixture(), line = await openLine(new URL(process.env.TEST_DATABASE_URL!));
  const url = new URL(line.url), failures: string[] = [];
  url.searchParams.set('options', `-c search_path=${(await f.pool.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema}`);
  const pool = createDatabasePool(url.href, failure => failures.push(failure.phase));
  const now = Math.floor(Date.now() / 1000), issuer = 'https://iam.hanging.example.test/realms/accesslobby-first-party';
  await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, f.james, f.james]);
  await f.pool.query('INSERT INTO application_members(application_id,person_id) VALUES($1,$2)', [f.app.id, f.james]);
  await f.apps.grant(f.publisherOwner, f.app.id, f.james, undefined);
  await f.assignments.addReason(f.aOwner, f.a.id, { termId: await f.termOf(f.a.id, f.aOwner), capability: 'studio.write', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'direct' } });
  const client = (await f.pool.query<{ client_id: string }>('SELECT client_id FROM applications WHERE id=$1', [f.app.id])).rows[0]!.client_id;
  const auth = { issuer, subject: f.james, client, sid: randomUUID(), issuedAt: now - 1, expiresAt: now + 300 }, access = new OrganizationAccessCheck(pool);
  /** What the app learns, and after how many milliseconds. */
  const ask = async () => {
    const start = Date.now();
    const answer = await access.check(f.james, { installationId: f.a.id, capability: 'studio.write' }, auth, randomUUID()).then(result => result.decision as string, () => 'refused');
    return { answer, after: Date.now() - start };
  };
  return { ...f, pool, line, failures, ask, close: async () => { await pool.end(); await line.close(); await f.close(); } };
}

test('a database that goes silent never gives a yes, answers within 11 seconds and recovers by itself (CO4)', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await fixture();
  try {
    assert.equal((await f.ask()).answer, 'eligible');
    f.line.silence(true);
    // More callers than the pool has connections: one holds the open connection, the others wait for a new one.
    const first = await Promise.all(Array.from({ length: 15 }, f.ask));
    assert.deepEqual([...new Set(first.map(item => item.answer))], ['refused']);
    // At most 5 seconds for a connection and 6 for an answer on it. The rollback adds nothing: the pool closes that connection first.
    assert(Math.max(...first.map(item => item.after)) < 11_500, JSON.stringify(first));
    assert(f.failures.includes('active'), 'The fault is reported');
    assert.equal(f.pool.totalCount, 0, 'No silent connection is kept for the next caller');

    f.line.silence(false);
    const next = await f.ask();
    assert.equal(next.answer, 'eligible'); assert(next.after < 2_000, `Back after ${next.after} ms`);
  } finally { await f.close(); }
});

test('a check that waits behind another change is refused after about 3 seconds and leaves nothing locked (CO4)', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  try {
    await blocker.query('BEGIN'); await blocker.query('SELECT 1 FROM organization_memberships WHERE organization_id=$1 FOR UPDATE', [f.companyA.id]);
    const waited = await f.ask();
    assert.equal(waited.answer, 'refused'); assert(waited.after >= 2_900 && waited.after < 4_500, `Refused after ${waited.after} ms`);
    await blocker.query('ROLLBACK');
    assert.equal((await f.ask()).answer, 'eligible');
  } finally { blocker.release(); await f.close(); }
});
