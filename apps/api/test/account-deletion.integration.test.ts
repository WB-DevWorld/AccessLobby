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
    const appId = randomUUID();
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status)
      VALUES($1,'favourite-app','Favourite app',$2,'https://favourite.example.org/callback','https://favourite.example.org/','discoverable','authenticated_open','private-challenge','requested')`, [appId, operator]);
    await f.pool.query('INSERT INTO person_favourite_applications(person_id,application_id) VALUES($1,$3),($2,$3)', [person.id, reader, appId]);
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
    assert.deepEqual((await f.pool.query('SELECT person_id FROM person_favourite_applications')).rows.map(row => row.person_id), [reader], 'Only that person\'s favourites go');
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

test('completing records every sign-in binding; the removal is verified only when each is confirmed (DAT-002)', async () => {
  const { f, issuer, web, person, operator, reader, store, admin } = await fixture();
  try {
    // A second sign-in link for the same person (another issuer), captured at completion too.
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', ['https://other.fixture.invalid/realms/x', 'sub-2', person.id]);
    const { request } = await store.request(person.id, web, { confirm: true });
    await assert.rejects(admin.fulfil(operator, request.id, { capture: true, reference: 'ticket:del-6' }), refusal(409, 'deletion_request_not_completed'));
    await admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-6' });
    // A lost reply and a retry of the completion converge on the same single case.
    assert.equal((await admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-6' })).changed, false);
    const unverified = await admin.list(reader, { status: 'unverified' });
    assert.deepEqual(unverified.requests.map(item => item.id), [request.id]);
    const first = unverified.requests[0]!.fulfilment!;
    assert.equal(first.state, 'iam_pending'); assert.equal(first.bindings.length, 2);
    assert.ok(first.bindings.every(binding => binding.confirmedAt === null));
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM account_deletion_fulfilments WHERE request_id=$1', [request.id])).rows[0].n, 1);

    for (const invalid of [{}, { issuer, subject: web.subject }, { issuer, subject: web.subject, confirmation: 'x' }, { capture: 'yes', reference: 'ticket:a' },
      { issuer, subject: web.subject, confirmation: 'kc:removed-1', extra: 1 }]) {
      await assert.rejects(admin.fulfil(operator, request.id, invalid), refusal(400, 'invalid_deletion_fulfilment'));
    }
    await assert.rejects(admin.fulfil(reader, request.id, { issuer, subject: web.subject, confirmation: 'kc:removed-1' }), refusal(403, 'operator_access_denied'));
    // Email or a guessed subject never matches: only a captured issuer + subject does.
    await assert.rejects(admin.fulfil(operator, request.id, { issuer, subject: 'person@example.com', confirmation: 'kc:removed-1' }), refusal(404, 'deletion_binding_not_found'));
    const one = await admin.fulfil(operator, request.id, { issuer, subject: web.subject, confirmation: 'kc:removed-1' });
    assert.equal(one.changed, true); assert.equal(one.fulfilment!.state, 'iam_pending', 'One of two bindings is not yet verified');
    assert.equal((await admin.fulfil(operator, request.id, { issuer, subject: web.subject, confirmation: 'kc:removed-1' })).changed, false, 'A duplicate confirmation is harmless');
    await assert.rejects(admin.fulfil(operator, request.id, { issuer, subject: web.subject, confirmation: 'kc:other' }), refusal(409, 'deletion_binding_confirmed'));
    const done = await admin.fulfil(operator, request.id, { issuer: 'https://other.fixture.invalid/realms/x', subject: 'sub-2', confirmation: 'kc:removed-2' });
    assert.equal(done.fulfilment!.state, 'verified'); assert.ok(done.fulfilment!.verifiedAt);
    assert.equal((await admin.list(reader, { status: 'unverified' })).requests.length, 0);
    await assert.rejects(admin.fulfil(operator, request.id, { capture: true, reference: 'ticket:del-7' }), refusal(409, 'deletion_fulfilment_verified'));
    const audit = (await f.pool.query("SELECT action FROM operator_audit_events WHERE target_id=$1 ORDER BY id", [request.id])).rows.map(row => row.action);
    assert.deepEqual(audit, ['account.deletion_completed', 'account.deletion_binding_confirmed', 'account.deletion_binding_confirmed', 'account.deletion_verified']);
    // Evidence cannot be rewritten or removed.
    await assert.rejects(f.pool.query('UPDATE account_deletion_bindings SET confirmation=$2 WHERE request_id=$1', [request.id, 'kc:forged']), (error: any) => error.code === '55000');
    await assert.rejects(f.pool.query("UPDATE account_deletion_fulfilments SET state='iam_pending',verified_at=NULL WHERE request_id=$1", [request.id]), (error: any) => error.code === '55000');
    await assert.rejects(f.pool.query('DELETE FROM account_deletion_bindings WHERE request_id=$1', [request.id]), (error: any) => error.code === '55000');
  } finally { await f.close(); }
});

test('a link added after completion, a missing mapping or an old completion never reads as verified (DAT-002)', async () => {
  const { f, web, person, operator, store, admin } = await fixture();
  try {
    const { request } = await store.request(person.id, web, { confirm: true });
    await admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-8' });
    await admin.fulfil(operator, request.id, { issuer: web.issuer, subject: web.subject, confirmation: 'kc:removed-3' })
      .then(result => assert.equal(result.fulfilment!.state, 'verified'));

    // A second person whose link changes after completion.
    const other = randomUUID(), otherRequest = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [other]);
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [web.issuer, 'sub-a', other]);
    await f.pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [otherRequest, other]);
    await admin.decide(operator, otherRequest, { decision: 'completed', reference: 'ticket:del-9' });
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [web.issuer, 'sub-b', other]);
    const changed = await admin.fulfil(operator, otherRequest, { issuer: web.issuer, subject: 'sub-a', confirmation: 'kc:removed-4' });
    assert.equal(changed.fulfilment!.state, 'review_required', 'An uncaptured link blocks verification');
    const captured = await admin.fulfil(operator, otherRequest, { capture: true, reference: 'ticket:del-10' });
    assert.equal(captured.fulfilment!.state, 'iam_pending'); assert.equal(captured.fulfilment!.bindings.length, 2);
    assert.equal((await admin.fulfil(operator, otherRequest, { capture: true, reference: 'ticket:del-10' })).changed, false);
    assert.equal((await admin.fulfil(operator, otherRequest, { issuer: web.issuer, subject: 'sub-b', confirmation: 'kc:removed-5' })).fulfilment!.state, 'verified');

    // No link at all: review, never verified.
    const bare = randomUUID(), bareRequest = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [bare]);
    await f.pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [bareRequest, bare]);
    await admin.decide(operator, bareRequest, { decision: 'completed', reference: 'ticket:del-11' });
    assert.equal((await admin.fulfil(operator, bareRequest, { capture: true, reference: 'ticket:del-12' })).fulfilment!.state, 'review_required');

    // Completed before this check existed: unresolved until captured and confirmed.
    const legacy = randomUUID(), legacyRequest = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'suspended')", [legacy]);
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [web.issuer, 'sub-legacy', legacy]);
    await f.pool.query("ALTER TABLE account_deletion_requests DISABLE TRIGGER account_deletion_requests_capture_fulfilment");
    await f.pool.query(`INSERT INTO account_deletion_requests(id,person_id,status,closed_at,closed_by,reference)
      VALUES($1,$2,'completed',now(),$3,'ticket:old')`, [legacyRequest, legacy, operator]);
    await f.pool.query("ALTER TABLE account_deletion_requests ENABLE TRIGGER account_deletion_requests_capture_fulfilment");
    const listed = (await admin.list(operator, { status: 'unverified' })).requests.find(item => item.id === legacyRequest)!;
    assert.equal(listed.fulfilment!.state, 'legacy_unknown');
    await assert.rejects(admin.fulfil(operator, legacyRequest, { issuer: web.issuer, subject: 'sub-legacy', confirmation: 'kc:removed-6' }), refusal(409, 'deletion_fulfilment_unknown'));
    await f.pool.query("INSERT INTO account_deletion_fulfilments(request_id,state) VALUES($1,'legacy_unknown')", [legacyRequest]);
    await assert.rejects(admin.fulfil(operator, legacyRequest, { issuer: web.issuer, subject: 'sub-legacy', confirmation: 'kc:removed-6' }), refusal(409, 'deletion_fulfilment_unknown'));
    assert.equal((await admin.fulfil(operator, legacyRequest, { capture: true, reference: 'ticket:del-13' })).fulfilment!.state, 'iam_pending');
    assert.equal((await admin.fulfil(operator, legacyRequest, { issuer: web.issuer, subject: 'sub-legacy', confirmation: 'kc:removed-6' })).fulfilment!.state, 'verified');
  } finally { await f.close(); }
});

test('completion stops while the person is the last owner of an organization with members, and a deleted person is not re-enabled (DAT-002)', async () => {
  const { f, web, person, operator, store, admin } = await fixture();
  try {
    const org = randomUUID(), member = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [member]);
    await f.pool.query("INSERT INTO organizations(id,name,created_by) VALUES($1,'Deletion Org',$2)", [org, person.id]);
    await f.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'member','active')`, [org, person.id, member]);
    const { request } = await store.request(person.id, web, { confirm: true });
    await assert.rejects(admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-14' }), refusal(409, 'deletion_sole_owner'));
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [person.id])).rows[0].status, 'active', 'Nothing changed');
    await f.pool.query("UPDATE organization_memberships SET role='owner' WHERE organization_id=$1 AND person_id=$2", [org, member]);
    await admin.decide(operator, request.id, { decision: 'completed', reference: 'ticket:del-14' });
    const { PersonControlStore } = await import('../src/person-controls.js');
    const controls = new PersonControlStore(f.pool, new OperatorStore(f.pool));
    const version = (await f.pool.query('SELECT status_version FROM persons WHERE id=$1', [person.id])).rows[0].status_version;
    await assert.rejects(controls.change(operator, person.id, { status: 'active', reference: 'ticket:del-15', expectedVersion: version }), refusal(409, 'deletion_completed_person'));
  } finally { await f.close(); }
});
