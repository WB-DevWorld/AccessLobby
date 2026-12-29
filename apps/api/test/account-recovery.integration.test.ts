import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountRecoveryStore, AdminRecoveryRequestsStore, PublicRecoveryStore, newRecoveryKey, normalizeRecoveryKey, recoveryEmail, recoveryPolicy } from '../src/account-recovery.js';
import { AccountExportStore } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OperatorWaitingStore } from '../src/operator-waiting.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;
const newEmail = 'New.Person@Example.org';

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://recovery.fixture.invalid/realms/owned';
  const identities = new PostgresIdentityStore(f.pool);
  const web = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), authTime: now(), expiresAt: now() + 300 };
  const person = await identities.resolve(web);
  const operators = new OperatorStore(f.pool);
  const [first, second, reader] = [randomUUID(), randomUUID(), randomUUID()];
  await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[first, second, reader]]);
  await manageOperatorRole(f.pool, first, 'grant', 'identity_operator', 'recovery-first-fixture');
  await manageOperatorRole(f.pool, second, 'grant', 'identity_operator', 'recovery-second-fixture');
  await manageOperatorRole(f.pool, reader, 'grant', 'support_reader', 'recovery-reader-fixture');
  const account = new AccountRecoveryStore(f.pool), signedOut = new PublicRecoveryStore(f.pool), admin = new AdminRecoveryRequestsStore(f.pool, operators);
  /** Move an open request into the past, as if the days had gone by. */
  const age = (id: string, days: number) => f.pool.query(`UPDATE account_recovery_requests SET requested_at=requested_at-make_interval(days=>$2),
    expires_at=expires_at-make_interval(days=>$2),notified_at=notified_at-make_interval(days=>$2),wait_ends_at=wait_ends_at-make_interval(days=>$2) WHERE id=$1`, [id, days]);
  const open = async () => {
    const { recoveryKey } = await account.createKey(person.id, web, {});
    const { request } = await signedOut.request({ recoveryKey, newEmail });
    return { recoveryKey, id: request.id };
  };
  return { f, issuer, web, person, identities, first, second, reader, account, signedOut, admin, age, open };
}

test('a recovery key is long, random and forgiving to type; addresses are normalized', () => {
  const key = newRecoveryKey();
  assert.match(key, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.notEqual(key, newRecoveryKey());
  const plain = key.replaceAll('-', '');
  assert.equal(normalizeRecoveryKey(` ${key.toLowerCase().replaceAll('-', ' ')} `), plain);
  assert.equal(normalizeRecoveryKey('O'.repeat(16) + 'l'.repeat(8) + 'I'.repeat(8)), '0'.repeat(16) + '1'.repeat(16));
  for (const invalid of [null, 7, '', plain.slice(1), plain + 'A', 'U'.repeat(32)]) assert.equal(normalizeRecoveryKey(invalid), null);
  assert.equal(recoveryEmail(' New.Person@Example.org '), 'new.person@example.org');
  for (const invalid of ['x', 'a@b', 'a b@example.org', 'a@example.org\nBcc: x@y.org', `${'a'.repeat(65)}@example.org`]) assert.equal(recoveryEmail(invalid), null);
});

test('saving a key needs a recent sign-in, shows it once, stores only a hash and replaces the old one', async () => {
  const { f, web, person, account, signedOut } = await fixture();
  try {
    assert.equal((await account.status(person.id, web)).key, null);
    const { authTime: _authTime, ...noSignInTime } = web;
    for (const stale of [{ ...web, authTime: now() - recoveryPolicy.recentSignInSeconds - 5 }, noSignInTime]) {
      await assert.rejects(account.createKey(person.id, stale, {}), refusal(403, 'recent_sign_in_required'));
      await assert.rejects(account.removeKey(person.id, stale, {}), refusal(403, 'recent_sign_in_required'));
      assert.equal((await account.status(person.id, stale)).recentSignIn, false);
    }
    await assert.rejects(account.createKey(person.id, { ...web, client: 'matlao-web' }, {}), refusal(401, 'account_session_unauthorized'));
    const old = await account.createKey(person.id, web, {}), current = await account.createKey(person.id, web, {});
    const stored = JSON.stringify((await f.pool.query('SELECT * FROM account_recovery_keys')).rows);
    for (const key of [old.recoveryKey, current.recoveryKey]) assert(!stored.includes(key.replaceAll('-', '')) && !stored.includes(key));
    assert(!JSON.stringify(await account.status(person.id, web)).includes(current.recoveryKey));
    await assert.rejects(signedOut.request({ recoveryKey: old.recoveryKey, newEmail }), refusal(401, 'recovery_key_not_accepted'));
    assert.equal((await account.removeKey(person.id, web, {})).changed, true);
    assert.equal((await account.removeKey(person.id, web, {})).changed, false);
    // Wrong, replaced and removed keys all get the same answer.
    const wrongEnd = current.recoveryKey.slice(0, -1) + (current.recoveryKey.endsWith('0') ? '1' : '0');
    for (const recoveryKey of [old.recoveryKey, current.recoveryKey, wrongEnd, newRecoveryKey(), 'nonsense']) {
      await assert.rejects(signedOut.request({ recoveryKey, newEmail }), refusal(401, 'recovery_key_not_accepted'));
      await assert.rejects(signedOut.status({ recoveryKey }), refusal(401, 'recovery_key_not_accepted'));
    }
  } finally { await f.close(); }
});

test('a request opens once per account, keeps no address, and the signed-in person can stop it', async () => {
  const { f, web, person, account, signedOut } = await fixture();
  try {
    const { recoveryKey } = await account.createKey(person.id, web, {});
    await assert.rejects(signedOut.status({ recoveryKey }), refusal(404, 'recovery_request_not_found'));
    await assert.rejects(signedOut.request({ recoveryKey, newEmail: 'nope' }), refusal(400, 'invalid_recovery_email'));
    assert.equal((await account.websiteNotes(person.id)).accountRecoveryOpen, undefined);
    const [one, two] = await Promise.all([signedOut.request({ recoveryKey, newEmail }), signedOut.request({ recoveryKey, newEmail })]);
    assert.equal(one.request.id, two.request.id); assert.deepEqual([one.changed, two.changed].sort(), [false, true]);
    await assert.rejects(signedOut.request({ recoveryKey, newEmail: 'other@example.org' }), refusal(409, 'recovery_email_differs'));
    const stored = JSON.stringify((await f.pool.query('SELECT * FROM account_recovery_requests')).rows).toLowerCase();
    assert(!stored.includes('@'), 'No email address is stored');
    assert(!JSON.stringify(one).includes(person.id), 'The signed-out answer names no account');
    assert.equal((await account.websiteNotes(person.id)).accountRecoveryOpen, true);
    // While it is open the key cannot be swapped or removed; stopping it is the way.
    await assert.rejects(account.createKey(person.id, web, {}), refusal(409, 'recovery_request_open'));
    await assert.rejects(account.removeKey(person.id, web, {}), refusal(409, 'recovery_request_open'));
    await assert.rejects(account.cancel(person.id, web, { requestId: randomUUID() }), refusal(404, 'recovery_request_not_found'));
    const stopped = await account.cancel(person.id, web, { requestId: one.request.id });
    assert.equal(stopped.changed, true); assert.equal(stopped.request?.status, 'cancelled'); assert.equal(stopped.key, null);
    assert.equal((await account.cancel(person.id, web, { requestId: one.request.id })).changed, false);
    assert.equal((await account.websiteNotes(person.id)).accountRecoveryOpen, undefined);
    assert.equal((await signedOut.status({ recoveryKey })).request.status, 'cancelled');
    await assert.rejects(signedOut.request({ recoveryKey, newEmail }), refusal(401, 'recovery_key_not_accepted'));
    const exported = await new AccountExportStore(f.pool).export(person.id, web);
    assert.deepEqual(exported.recoveryRequests.map(item => item.status), ['cancelled']);
    assert(!/key_hash|lookup|digest/.test(JSON.stringify(exported)));
  } finally { await f.close(); }
});

test('operators must send the notice, wait, and approve as two different people before completion', async () => {
  const { f, issuer, web, person, identities, first, second, reader, account, signedOut, admin, age, open } = await fixture();
  try {
    await new PeerSessions(f.pool, issuer, async () => true).issue({ ...web, client: 'matlao-web', sid: randomUUID() }, person.id);
    const { recoveryKey, id } = await open();
    const approve = (who: string, email = newEmail) => admin.decide(who, id, { action: 'approve', reference: `ticket:${who.slice(0, 8)}`, newEmail: email });
    const complete = (who: string) => admin.decide(who, id, { action: 'complete', reference: 'ticket:done' });
    const notice = (who: string) => admin.decide(who, id, { action: 'notice_sent', reference: 'ticket:notice' });
    const seen = await admin.list(reader, {});
    assert.equal(seen.canManage, false); assert(seen.requests.length > 0 && seen.requests.every(item => item.signInIds.length === 0), 'Only an identity operator sees the sign-in ID');
    await assert.rejects(admin.list(person.id, {}), refusal(403, 'operator_access_denied'));
    await assert.rejects(notice(reader), refusal(403, 'operator_access_denied'));
    await assert.rejects(approve(first), refusal(409, 'recovery_notice_required'));
    await assert.rejects(complete(first), refusal(409, 'recovery_notice_required'));

    const waiting = await notice(first);
    assert.equal(waiting.request.status, 'waiting');
    const wait = Date.parse(waiting.request.waitEndsAt!) - Date.now();
    assert(wait > (recoveryPolicy.waitDays - 0.01) * 86_400_000 && wait <= recoveryPolicy.waitDays * 86_400_000);
    assert.equal((await notice(second)).changed, false, 'A second notice does not move the wait');
    await assert.rejects(approve(first), refusal(409, 'recovery_wait_not_over'));
    await age(id, recoveryPolicy.waitDays);

    await assert.rejects(approve(first, 'attacker@example.net'), refusal(409, 'recovery_email_mismatch'));
    assert.equal((await approve(first)).request.status, 'waiting');
    await assert.rejects(approve(first), refusal(409, 'recovery_second_operator_required'));
    await assert.rejects(complete(first), refusal(409, 'recovery_approvals_required'));
    const listed = (await admin.list(first, {})).requests[0]!;
    assert.equal(listed.approvedByYou, true); assert.equal(listed.signInIds.length, 1); assert.deepEqual(listed.approvals.map(item => item.by), [first]);
    assert.equal((await approve(second)).request.status, 'approved');

    const done = await complete(second);
    assert.equal(done.request.status, 'completed');
    assert.equal((await complete(second)).changed, false, 'An exact retry changes nothing');
    await assert.rejects(admin.decide(first, id, { action: 'decline', reference: 'ticket:late' }), refusal(409, 'recovery_request_closed'));
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM peer_session_receipts WHERE person_id=$1', [person.id])).rows[0].n, 0);
    await assert.rejects(account.status(person.id, web), refusal(401, 'session_ended'));
    assert.equal((await identities.resolve(web)).id, person.id, 'The same AccessLobby person continues');
    assert.equal((await f.pool.query('SELECT contact_digest FROM account_recovery_requests')).rows[0].contact_digest, null);
    assert.equal((await signedOut.status({ recoveryKey })).request.status, 'completed');
    await assert.rejects(signedOut.request({ recoveryKey, newEmail }), refusal(401, 'recovery_key_not_accepted'));
    const audit = (await f.pool.query("SELECT actor_person_id,action FROM operator_audit_events WHERE target_type='recovery_request' ORDER BY id")).rows;
    assert.deepEqual(audit.map(row => [row.actor_person_id, row.action]), [[first, 'account.recovery_notice_sent'], [first, 'account.recovery_approved'],
      [second, 'account.recovery_approved'], [second, 'account.recovery_completed']]);
    assert.equal((await admin.list(first, {})).requests.length, 0);
    assert.equal((await admin.list(first, { status: 'closed' })).requests[0]!.status, 'completed');
  } finally { await f.close(); }
});

test('two operators approving at the same moment both count, and one operator pressing twice does not', async () => {
  const { f, first, second, admin, age, open } = await fixture();
  try {
    const { id } = await open();
    await admin.decide(first, id, { action: 'notice_sent', reference: 'ticket:notice' });
    await age(id, recoveryPolicy.waitDays);
    const approve = (who: string) => admin.decide(who, id, { action: 'approve', reference: 'ticket:approve', newEmail });
    const twice = await Promise.allSettled([approve(first), approve(first)]);
    assert.deepEqual(twice.map(item => item.status).sort(), ['fulfilled', 'rejected']);
    assert.equal((await admin.list(first, {})).requests[0]!.status, 'waiting');
    assert.equal((await approve(second)).request.status, 'approved');
    await assert.rejects(f.pool.query('INSERT INTO account_recovery_approvals(request_id,approved_by,reference) VALUES($1,$2,$3)', [id, first, 'ticket:direct']),
      (error: any) => error.code === '23505');
  } finally { await f.close(); }
});

test('the console needs a second sign-in step for everything except declining', async () => {
  const { f, web, first, admin, identities, open } = await fixture();
  try {
    const { id } = await open();
    const operatorWeb = { ...web, subject: randomUUID(), sid: randomUUID() };
    const operator = await identities.resolve(operatorWeb);
    await manageOperatorRole(f.pool, operator.id, 'grant', 'identity_operator', 'recovery-web-fixture');
    await assert.rejects(admin.decide(operator.id, id, { action: 'notice_sent', reference: 'ticket:notice' }, operatorWeb), refusal(403, 'operator_step_up_required'));
    assert.equal((await admin.decide(operator.id, id, { action: 'notice_sent', reference: 'ticket:notice' }, { ...operatorWeb, acr: '2' })).changed, true);
    assert.equal((await admin.decide(operator.id, id, { action: 'decline', reference: 'ticket:stop' }, operatorWeb)).request.status, 'declined');
    for (const invalid of [{ action: 'approve', reference: 'ticket:one' }, { action: 'finish', reference: 'ticket:one' }, { action: 'decline', reference: 'x' }, null]) {
      await assert.rejects(admin.decide(first, id, invalid), refusal(400, 'invalid_recovery_decision'));
    }
  } finally { await f.close(); }
});

test('old requests expire, repeats are limited, and operators and suspended people are refused', async () => {
  const { f, person, first, account, signedOut, admin, age, open } = await fixture();
  try {
    const { recoveryKey, id } = await open();
    await age(id, recoveryPolicy.openDays + 1);
    assert.equal((await signedOut.status({ recoveryKey })).request.status, 'expired');
    assert.equal((await account.websiteNotes(person.id)).accountRecoveryOpen, undefined);
    await assert.rejects(admin.decide(first, id, { action: 'notice_sent', reference: 'ticket:late' }), refusal(409, 'recovery_request_closed'));
    assert.equal((await admin.list(first, { status: 'closed' })).requests[0]!.status, 'expired');
    for (let count = 0; count < recoveryPolicy.requestLimit; count++) {
      const again = await signedOut.request({ recoveryKey, newEmail });
      assert.equal(again.changed, true);
      await admin.decide(first, again.request.id, { action: 'decline', reference: 'ticket:no' });
    }
    await assert.rejects(signedOut.request({ recoveryKey, newEmail }), refusal(409, 'recovery_request_limit'));
    const page = await admin.list(first, { status: 'closed' });
    assert.equal(page.requests.length, recoveryPolicy.requestLimit + 1);
    assert.deepEqual((await admin.list(first, { status: 'closed', after: page.requests[1]!.id })).requests.map(item => item.id), page.requests.slice(2).map(item => item.id));
    await f.pool.query("UPDATE account_recovery_requests SET requested_at=requested_at-interval '40 days',expires_at=expires_at-interval '40 days'");
    await manageOperatorRole(f.pool, person.id, 'grant', 'support_reader', 'recovery-protected-fixture');
    await assert.rejects(signedOut.request({ recoveryKey, newEmail }), refusal(409, 'recovery_not_available'));
    await manageOperatorRole(f.pool, person.id, 'revoke', 'support_reader', 'recovery-protected-fixture');
    const last = await signedOut.request({ recoveryKey, newEmail });
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [person.id]);
    await assert.rejects(admin.decide(first, last.request.id, { action: 'notice_sent', reference: 'ticket:held' }), refusal(409, 'recovery_person_suspended'));
    await admin.decide(first, last.request.id, { action: 'decline', reference: 'ticket:held' });
    await assert.rejects(signedOut.request({ recoveryKey, newEmail }), refusal(409, 'recovery_not_available'));
  } finally { await f.close(); }
});

test('the console shows a recovery request as waiting only while an operator can act on it', async () => {
  const { f, web, person, first, second, reader, account, admin, age, open } = await fixture();
  try {
    const waiting = new OperatorWaitingStore(new OperatorStore(f.pool));
    const recovery = async () => (await waiting.summary(reader)).queues.find(item => item.queue === 'recovery')!;
    const none = { queue: 'recovery', count: 0, since: null, lapsesAt: null };
    await assert.rejects(waiting.summary(person.id), refusal(403, 'operator_access_denied'));
    assert.deepEqual((await waiting.summary(reader)).queues.map(item => [item.queue, item.count]),
      [['recovery', 0], ['owners', 0], ['approvals', 0], ['deletions', 0], ['reports', 0], ['agents', 0], ['changes', 0]]);

    const { id } = await open();
    const asked = (await admin.list(first, {})).requests[0]!;
    assert.deepEqual(await recovery(), { queue: 'recovery', count: 1, since: asked.requestedAt, lapsesAt: asked.expiresAt });

    // During the wait nobody can do anything; afterwards it waits again, from the end of the wait.
    await admin.decide(first, id, { action: 'notice_sent', reference: 'ticket:1' });
    assert.deepEqual(await recovery(), none);
    await age(id, recoveryPolicy.waitDays);
    const ready = (await admin.list(first, {})).requests[0]!;
    assert.deepEqual(await recovery(), { queue: 'recovery', count: 1, since: ready.waitEndsAt, lapsesAt: ready.expiresAt });
    for (const operator of [first, second]) await admin.decide(operator, id, { action: 'approve', reference: 'ticket:1', newEmail });
    assert.equal((await recovery()).count, 1);

    // Stopped or lapsed requests no longer wait.
    await account.cancel(person.id, web, { requestId: id });
    assert.deepEqual(await recovery(), none);
    const next = await open();
    assert.equal((await recovery()).count, 1);
    await age(next.id, recoveryPolicy.openDays);
    assert.deepEqual(await recovery(), none);
  } finally { await f.close(); }
});

test('the other operator queues are counted from what is still open', async () => {
  const { f, person, reader } = await fixture();
  try {
    const waiting = new OperatorWaitingStore(new OperatorStore(f.pool));
    await f.pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [randomUUID(), person.id]);
    const deletions = (await waiting.summary(reader)).queues.find(item => item.queue === 'deletions')!;
    assert.equal(deletions.count, 1);
    assert.ok(deletions.since); assert.equal(deletions.lapsesAt, null);
  } finally { await f.close(); }
});
