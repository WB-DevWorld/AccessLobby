import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountDeletionStore, AdminDeletionRequestsStore, accountDeletionContract } from '../src/account-deletion.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://deletion.fixture.invalid/realms/owned';
  const identities = new PostgresIdentityStore(f.pool);
  const web = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
  const person = await identities.resolve(web);
  const operator = randomUUID(), reader = randomUUID();
  await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[operator, reader]]);
  await manageOperatorRole(f.pool, operator, 'grant', 'identity_operator', 'deletion-operator-fixture');
  await manageOperatorRole(f.pool, reader, 'grant', 'support_reader', 'deletion-reader-fixture');
  const operators = new OperatorStore(f.pool);
  return { f, issuer, web, person, operator, reader, store: new AccountDeletionStore(f.pool),
    admin: new AdminDeletionRequestsStore(f.pool, operators), peers: new PeerSessions(f.pool, issuer, async () => true) };
}

test('a person requests deletion once, sees it, and can cancel it while it is open', async () => {
  const { f, web, person, store } = await fixture();
  try {
    assert.deepEqual(await store.status(person.id, web), { contract: accountDeletionContract, dueDays: 30, request: null });
    for (const invalid of [null, {}, { confirm: 'yes' }, { confirm: true, extra: 1 }]) {
      await assert.rejects(store.request(person.id, web, invalid), refusal(400, 'invalid_deletion_request'));
    }
    await assert.rejects(store.request(person.id, { ...web, client: 'matlao-web' }, { confirm: true }), refusal(401, 'account_session_unauthorized'));
    const first = await store.request(person.id, web, { confirm: true });
    assert.equal(first.changed, true); assert.equal(first.request.status, 'requested');
    assert.equal(Date.parse(first.request.dueAt) - Date.parse(first.request.requestedAt), 30 * 86_400_000);
    const again = await store.request(person.id, web, { confirm: true });
    assert.equal(again.changed, false); assert.equal(again.request.id, first.request.id);
    await assert.rejects(store.cancel(person.id, web, { requestId: randomUUID() }), refusal(404, 'deletion_request_not_found'));
    const cancelled = await store.cancel(person.id, web, { requestId: first.request.id });
    assert.equal(cancelled.request.status, 'cancelled');
    assert.equal((await store.cancel(person.id, web, { requestId: first.request.id })).changed, false);
    const second = await store.request(person.id, web, { confirm: true });
    assert.notEqual(second.request.id, first.request.id, 'A new request can follow a cancelled one');
  } finally { await f.close(); }
});

test('only an identity operator closes a request; completing suspends the person and ends their app sessions', async () => {
  const { f, web, person, operator, reader, store, admin, peers } = await fixture();
  try {
    await peers.issue({ ...web, client: 'matlao-web', sid: randomUUID() }, person.id);
    const { request } = await store.request(person.id, web, { confirm: true });
    const queue = await admin.list(reader, {});
    assert.equal(queue.canManage, false);
    assert.deepEqual(queue.requests.map(item => [item.id, item.personId, item.status]), [[request.id, person.id, 'requested']]);
    assert.equal((await admin.list(operator, {})).canManage, true);
    await assert.rejects(admin.list(person.id, {}), refusal(403, 'operator_access_denied'));
    await assert.rejects(admin.list(operator, { status: 'all' }), refusal(400, 'invalid_deletion_query'));
    await assert.rejects(admin.decide(reader, request.id, { decision: 'completed', reference: 'ticket:del-1' }), refusal(403, 'operator_access_denied'));
    await assert.rejects(admin.decide(operator, request.id, { decision: 'deleted', reference: 'ticket:del-1' }), refusal(400, 'invalid_deletion_decision'));

    const done = await admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-1' });
    assert.equal(done.changed, true); assert.equal(done.request.status, 'completed');
    assert.equal((await admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-1' })).changed, false, 'An exact retry changes nothing');
    await assert.rejects(admin.decide(operator, request.id, { decision: 'declined', reference: 'ticket:del-2' }), refusal(409, 'deletion_request_closed'));
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [person.id])).rows[0].status, 'suspended');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM peer_session_receipts WHERE person_id=$1', [person.id])).rows[0].n, 0);
    const audit = (await f.pool.query("SELECT action FROM operator_audit_events WHERE reference='ticket:del-1' ORDER BY id")).rows.map(row => row.action);
    assert.deepEqual(audit, ['person.suspended', 'account.deletion_completed']);
    assert.equal((await admin.list(operator, {})).requests.length, 0);
    assert.equal((await admin.list(operator, { status: 'closed' })).requests[0]!.status, 'completed');
    // The suspended person can no longer use the account pages.
    await assert.rejects(store.status(person.id, web), refusal(403, 'identity_suspended'));
  } finally { await f.close(); }
});

test('a request from an operator is not completed while they hold a role, and nobody decides their own', async () => {
  const { f, operator, admin } = await fixture();
  try {
    const other = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [other]);
    await manageOperatorRole(f.pool, other, 'grant', 'support_reader', 'deletion-protected-fixture');
    const id = randomUUID(), own = randomUUID();
    await f.pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested'),($3,$4,'requested')", [id, other, own, operator]);
    await assert.rejects(admin.decide(operator, id, { decision: 'completed', reference: 'ticket:del-3' }), refusal(409, 'protected_operator_person'));
    await assert.rejects(admin.decide(operator, own, { decision: 'declined', reference: 'ticket:del-4' }), refusal(403, 'self_deletion_decision_forbidden'));
    const declined = await admin.decide(operator, id, { decision: 'declined', reference: 'ticket:del-5' });
    assert.equal(declined.request.status, 'declined');
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [other])).rows[0].status, 'active');
    // The database keeps one open request per person and consistent closing fields.
    await assert.rejects(f.pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [randomUUID(), operator]), (error: any) => error.code === '23505');
    await assert.rejects(f.pool.query("INSERT INTO account_deletion_requests(id,person_id,status,closed_at) VALUES($1,$2,'completed',now())", [randomUUID(), other]), (error: any) => error.code === '23514');
  } finally { await f.close(); }
});
