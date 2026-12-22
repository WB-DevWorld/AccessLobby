import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { accountConnectionQuery, AccountConnectionsStore } from '../src/account-connections.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://connections.fixture.invalid/realms/owned';
  const web = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
  const person = await new PostgresIdentityStore(f.pool).resolve(web);
  return { f, issuer, web, person, store: new AccountConnectionsStore(f.pool), peers: new PeerSessions(f.pool, issuer, async () => true) };
}

test('an app sign-in is listed once; the AccessLobby web itself is not a connected app', async () => {
  const { f, web, person, store } = await fixture();
  try {
    await store.record(person.id, web);
    const app = { ...web, client: 'matlao-web', sid: randomUUID() };
    await store.record(person.id, app);
    await store.record(person.id, app);
    const list = await store.connections(person.id, web);
    assert.equal(list.contract, 'accesslobby.account-connections.v0.1');
    assert.deepEqual(list.connections.map(item => item.clientId), ['matlao-web']);
    assert.equal(list.connections[0]!.version, 1, 'A repeat within the refresh window does not write');
    assert.equal(list.connections[0]!.currentSessions, 0);
  } finally { await f.close(); }
});

test('disconnect ends only that app\'s recorded sessions, keeps other apps, and is recorded in history', async () => {
  const { f, web, person, store, peers } = await fixture();
  try {
    const matlao = { ...web, client: 'matlao-web', sid: randomUUID() };
    const other = { ...web, client: 'enben-notes', sid: randomUUID() };
    for (const actor of [matlao, other]) { await store.record(person.id, actor); await peers.issue(actor, person.id); }
    await peers.issue({ ...matlao, sid: randomUUID() }, person.id);
    const before = await store.connections(person.id, web);
    const target = before.connections.find(item => item.clientId === 'matlao-web')!;
    assert.equal(target.currentSessions, 2);

    await assert.rejects(store.disconnect(person.id, web, 'matlao-web', { expectedVersion: target.version + 5 }), refusal(409, 'app_connection_changed'));
    const result = await store.disconnect(person.id, web, 'matlao-web', { expectedVersion: target.version });
    assert.deepEqual(result, { contract: 'accesslobby.account-connections.v0.1', clientId: 'matlao-web', disconnected: true, changed: true, sessionsEnded: 2 });
    const again = await store.disconnect(person.id, web, 'matlao-web', { expectedVersion: target.version });
    assert.equal(again.changed, false, 'A retried request succeeds without repeating');

    const receipts = await f.pool.query<{ client_id: string }>('SELECT client_id FROM peer_session_receipts WHERE person_id=$1', [person.id]);
    assert.deepEqual(receipts.rows.map(row => row.client_id), ['enben-notes']);
    assert.deepEqual((await store.connections(person.id, web)).connections.map(item => item.clientId), ['enben-notes']);
    const history = await store.history(person.id, web);
    assert.equal(history.events[0]!.action, 'app_disconnected');
    assert.equal(history.events[0]!.clientId, 'matlao-web');
    const personRow = await f.pool.query('SELECT status FROM persons WHERE id=$1', [person.id]);
    assert.equal(personRow.rows[0].status, 'active', 'The AccessLobby identity is untouched');
  } finally { await f.close(); }
});

test('only a token issued after the disconnect brings the app back', async () => {
  const { f, web, person, store } = await fixture();
  try {
    const old = { ...web, client: 'matlao-web', sid: randomUUID(), issuedAt: now() - 60 };
    await store.record(person.id, old);
    const [row] = (await store.connections(person.id, web)).connections;
    await store.disconnect(person.id, web, 'matlao-web', { expectedVersion: row!.version });
    await store.record(person.id, old);
    assert.equal((await store.connections(person.id, web)).connections.length, 0, 'A token from before the disconnect does not reconnect');
    await f.pool.query(`UPDATE person_application_connections SET disconnected_at=now()-interval '10 seconds' WHERE person_id=$1`, [person.id]);
    await store.record(person.id, { ...old, issuedAt: now() });
    assert.deepEqual((await store.connections(person.id, web)).connections.map(item => item.clientId), ['matlao-web']);
  } finally { await f.close(); }
});

test('disconnect refuses unknown, first-party, malformed and other people\'s apps', async () => {
  const { f, web, person, store, issuer } = await fixture();
  try {
    const stranger = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const strangerPerson = await new PostgresIdentityStore(f.pool).resolve(stranger);
    await store.record(strangerPerson.id, { ...stranger, client: 'matlao-web' });
    await assert.rejects(store.disconnect(person.id, web, 'matlao-web', { expectedVersion: 1 }), refusal(404, 'app_connection_not_found'));
    await assert.rejects(store.disconnect(person.id, web, 'accesslobby-web', { expectedVersion: 1 }), refusal(404, 'app_connection_not_found'));
    await assert.rejects(store.disconnect(person.id, web, 'Bad Client', { expectedVersion: 1 }), refusal(404, 'app_connection_not_found'));
    await assert.rejects(store.disconnect(person.id, web, 'matlao-web', { expectedVersion: 1, extra: true }), refusal(400, 'invalid_app_disconnect'));
    await assert.rejects(store.disconnect(person.id, { ...web, client: 'matlao-web' }, 'matlao-web', { expectedVersion: 1 }),
      refusal(401, 'account_session_unauthorized'), 'Only the AccessLobby web may disconnect');
    assert.equal((await store.connections(strangerPerson.id, stranger)).connections.length, 1);
  } finally { await f.close(); }
});

test('the list is read in pages, most recently active first, without skipping or repeating an app', async () => {
  const { f, web, person, store } = await fixture();
  try {
    // Two apps share one exact time, and all times differ by less than a millisecond.
    await f.pool.query(`INSERT INTO person_application_connections(person_id,client_id,first_connected_at,last_signed_in_at)
      SELECT $1,'app-'||lpad(n::text,2,'0'),now(),'2026-12-20T10:00:00Z'::timestamptz+make_interval(secs => (n/2)*0.000001)
      FROM generate_series(1,60) n`, [person.id]);
    const seen: string[] = []; let after: string | null = null, pages = 0;
    do {
      const page: Awaited<ReturnType<typeof store.connections>> = await store.connections(person.id, web, after ? { after } : {});
      seen.push(...page.connections.map(item => item.clientId)); after = page.nextCursor; pages++;
      assert.equal(page.truncated, page.nextCursor !== null);
    } while (after && pages < 10);
    assert.equal(pages, 3); assert.equal(seen.length, 60); assert.equal(new Set(seen).size, 60);
    assert.equal(seen[0], 'app-60');
  } finally { await f.close(); }
});

test('search matches app names and client IDs literally, inside the person\'s own list', async () => {
  const { f, web, person, store, issuer } = await fixture();
  try {
    const other = { ...web, subject: randomUUID(), sid: randomUUID(), issuer };
    const otherPerson = await new PostgresIdentityStore(f.pool).resolve(other);
    for (const client of ['matlao-web', 'enben_notes', 'enbenxnotes']) await store.record(person.id, { ...web, client });
    await store.record(otherPerson.id, { ...other, client: 'matlao-other' });
    const find = async (q: string) => (await store.connections(person.id, web, { q })).connections.map(item => item.clientId).sort();
    assert.deepEqual(await find('MATLAO'), ['matlao-web']);
    assert.deepEqual(await find('n_n'), ['enben_notes'], 'An underscore is not a wildcard');
    assert.deepEqual(await find('%'), []);
    assert.equal((await find('')).length, 3);
  } finally { await f.close(); }
});

test('the connections query accepts only its own search and cursor', () => {
  assert.deepEqual(accountConnectionQuery({ q: ' Matlao ', after: '2026-12-20T10:00:00.000001Z_enben_notes' }),
    { q: 'Matlao', after: { at: '2026-12-20T10:00:00.000001Z', clientId: 'enben_notes' } });
  for (const bad of [{ page: '2' }, { q: ['a', 'b'] }, { q: 'x'.repeat(81) }, { q: 'a\u0000' }, { after: '' }, { after: 'matlao-web' },
    { after: '2026-02-30T10:00:00.000001Z_matlao-web' }, { after: '2026-12-20T25:00:00.000001Z_matlao-web' }, [], 'q']) {
    assert.throws(() => accountConnectionQuery(bad), refusal(400, 'invalid_account_connections_query'));
  }
});
