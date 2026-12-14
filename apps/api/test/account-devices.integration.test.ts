import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountDevicesStore } from '../src/account-devices.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { isCurrentDevice, PostgresIdentityStore } from '../src/identity.js';
import { SessionRevocations } from '../src/logout.js';
import { OperatorError } from '../src/operators.js';
import { PeerSessionError, PeerSessions } from '../src/peer-sessions.js';
import { authenticateBearer } from '../src/request-budget-gate.js';
import { RequestBudgets } from '../src/request-budget.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;
const ended = (error: unknown) => error instanceof PeerSessionError && error.status === 401;

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://devices.fixture.invalid/realms/owned';
  const signedIn = now() - 600;
  const laptop: AuthenticatedSubject = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
    issuedAt: signedIn, authTime: signedIn, expiresAt: now() + 900 };
  const phone = { ...laptop, sid: randomUUID() };
  const identities = new PostgresIdentityStore(f.pool), revocations = new SessionRevocations(f.pool);
  const person = await identities.resolve(laptop);
  const request = (actor: AuthenticatedSubject, ownLogout = false) => authenticateBearer({ budgets: new RequestBudgets(),
    verifyToken: async () => actor, isUnavailable: () => false, resolve: subject => identities.resolve(subject),
    ...(ownLogout ? {} : { isRevoked: (from: string, sid: string, authTime?: number) => revocations.isRevoked(from, sid, authTime) }) },
  { authorization: 'Bearer token', serverRemoteAddress: '127.0.0.1', charge: () => ({ allowed: true }) as never });
  return { f, issuer, laptop, phone, person, request, revocations, store: new AccountDevicesStore(f.pool),
    peers: new PeerSessions(f.pool, issuer, async () => true) };
}
const status = async (result: ReturnType<Awaited<ReturnType<typeof fixture>>['request']>) => {
  const value = await result; return value.ok ? 200 : `${value.rejection.status} ${value.rejection.error}`;
};

test('other devices lose AccessLobby and every app, while the asking browser keeps both', async () => {
  const { f, laptop, phone, person, store, peers, request } = await fixture();
  try {
    const app = 'matlao-web';
    const here = await peers.issue({ ...laptop, client: app }, person.id);
    const hereWeb = await peers.issue(laptop, person.id);
    const there = await peers.issue({ ...phone, client: app }, person.id);
    const thereWeb = await peers.issue(phone, person.id);
    assert.deepEqual(await store.endOthers(person.id, laptop, {}),
      { contract: 'accesslobby.account-devices.v0.1', othersEnded: true, receiptCount: 2 });
    await assert.rejects(peers.status(there.receipt, app), ended);
    await assert.rejects(peers.status(thereWeb.receipt, 'accesslobby-web'), ended);
    assert.equal((await peers.status(here.receipt, app)).active, true);
    assert.equal((await peers.status(hereWeb.receipt, 'accesslobby-web')).active, true);
    assert.equal(await status(request(phone)), '401 session_ended');
    assert.equal(await status(request(laptop)), 200);
    assert.equal(await status(request({ ...laptop, client: app, issuedAt: now() })), 200, 'Apps can keep renewing in this browser');
    await assert.rejects(store.list(person.id, phone), refusal(401, 'session_ended'));
    const history = await store.history(person.id, laptop);
    assert.deepEqual(history.events.map(event => [event.action, event.clientId, event.receiptCount]),
      [['other_devices_signed_out', 'accesslobby-web', 2]]);
  } finally { await f.close(); }
});

test('a device AccessLobby has no record of is refused even with a renewed token, until the password is typed again', async () => {
  const { f, laptop, phone, person, store, peers, request, revocations } = await fixture();
  try {
    assert.equal((await store.endOthers(person.id, laptop, undefined)).receiptCount, 0);
    assert.equal(await revocations.isRevoked(phone.issuer, phone.sid!), false, 'Only the cutoff can refuse this one');
    // A refresh, or silently reusing the 30-day sign-in, issues a later token with the old sign-in time.
    const renewed = { ...phone, issuedAt: now() + 5, expiresAt: now() + 900 };
    assert.equal(await status(request(renewed)), '401 session_ended');
    await assert.rejects(peers.issue({ ...renewed, client: 'matlao-web' }, person.id), ended);
    await assert.rejects(store.endOthers(person.id, renewed, {}), refusal(401, 'session_ended'), 'It cannot end the owner instead');
    const typedAgain = { ...renewed, sid: randomUUID(), authTime: now() + 2, issuedAt: now() + 2 };
    assert.equal(await status(request(typedAgain)), 200);
    assert.equal((await peers.issue({ ...typedAgain, client: 'matlao-web' }, person.id)).contract, 'accesslobby.peer-session.v0.1');
  } finally { await f.close(); }
});

test('an ended device can still finish its own shared sign-out', async () => {
  const { f, laptop, phone, person, store, request, revocations } = await fixture();
  try {
    await store.endOthers(person.id, laptop, {});
    assert.equal(await status(request(phone, true)), 200);
    assert.equal(await revocations.revokeAuthenticated(phone, person.id, 'self-end:fixture'), true);
  } finally { await f.close(); }
});

test('a later request from another browser keeps that one and ends the first', async () => {
  const { f, laptop, person, store, request } = await fixture();
  try {
    await store.endOthers(person.id, laptop, {});
    const tablet = { ...laptop, sid: randomUUID(), authTime: now() + 2, issuedAt: now() + 2 };
    await store.endOthers(person.id, tablet, {});
    assert.equal(await status(request(tablet)), 200);
    assert.equal(await status(request(laptop)), '401 session_ended');
    assert.equal((await f.pool.query('SELECT 1 FROM person_device_cutoffs')).rowCount, 1);
  } finally { await f.close(); }
});

test('two browsers asking at the same moment leave exactly one signed in', async () => {
  const { f, laptop, phone, person, store, request } = await fixture();
  try {
    const results = await Promise.allSettled([store.endOthers(person.id, laptop, {}), store.endOthers(person.id, phone, {})]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.deepEqual([await status(request(laptop)), await status(request(phone))].sort(), ['401 session_ended', 200].sort());
  } finally { await f.close(); }
});

test('other people, other clients and unexpected input are refused or untouched', async () => {
  const { f, issuer, laptop, person, store, peers, request } = await fixture();
  try {
    const neighbour = { ...laptop, subject: randomUUID(), sid: randomUUID() };
    const other = await new PostgresIdentityStore(f.pool).resolve(neighbour);
    const receipt = await peers.issue(neighbour, other.id);
    for (const input of [{ personId: other.id }, [], 'all', 1]) {
      await assert.rejects(store.endOthers(person.id, laptop, input), refusal(400, 'invalid_other_devices_end'));
    }
    await assert.rejects(store.endOthers(person.id, { ...laptop, client: 'matlao-web' }, {}), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(store.endOthers(other.id, laptop, {}), refusal(401, 'account_session_unauthorized'));
    await store.endOthers(person.id, laptop, {});
    assert.equal((await peers.status(receipt.receipt, 'accesslobby-web')).active, true);
    assert.equal(await status(request(neighbour)), 200);
    assert.equal(isCurrentDevice({ notBefore: now() + 1, keptIssuer: 'https://elsewhere.invalid', keptSid: laptop.sid! },
      { ...laptop, issuer }), false, 'The kept sign-in belongs to one issuer');
  } finally { await f.close(); }
});

/** The sign-in service keeps the sid when the same person types the password again. */
test('typing the password again in an ended browser works with the same sid; its old tokens and receipts stay ended', async () => {
  const { f, laptop, phone, person, store, peers, request, revocations } = await fixture();
  try {
    const app = 'matlao-web', old = { ...phone, client: app };
    const before = await peers.issue(old, person.id);
    await store.endOthers(person.id, laptop, {});
    const again = { ...phone, authTime: now() + 2, issuedAt: now() + 2, expiresAt: now() + 900 };
    assert.equal(await status(request(again)), 200);
    const after = await peers.issue({ ...again, client: app }, person.id);
    assert.equal((await peers.status(after.receipt, app)).active, true);
    await assert.rejects(peers.status(before.receipt, app), ended);
    assert.equal(await status(request({ ...phone, issuedAt: now() })), '401 session_ended');
    const { authTime: _dropped, ...unknown } = again;
    assert.equal(await status(request(unknown)), '401 session_ended', 'No sign-in time, no way back');
    const rows = (await store.list(person.id, again)).sessions;
    assert.equal((await store.end(person.id, again, rows[0]!.handle, { expectedState: rows[0]!.expectedState })).changed, true);
    // The new sign-in can be ended like any other, from the app or from AccessLobby.
    const last = await peers.issue({ ...again, client: app }, person.id);
    await f.pool.query(`UPDATE revoked_oidc_sessions SET ended_at=to_timestamp($1)-interval '1 second'`, [again.authTime]);
    assert.equal((await peers.end(last.receipt, app)).ended, true);
    await f.pool.query('UPDATE revoked_oidc_sessions SET ended_at=to_timestamp($1)', [again.authTime]);
    assert.equal(await revocations.isRevoked(phone.issuer, phone.sid!, again.authTime), true);
    assert.equal(await status(request(again)), '401 session_ended');
  } finally { await f.close(); }
});

test('an ended receipt of the same browser does not block ending its new one', async () => {
  const { f, phone, person, store, peers, revocations } = await fixture();
  try {
    const app = 'matlao-web';
    await peers.issue({ ...phone, client: app }, person.id);
    await revocations.revoke(phone.issuer, phone.sid!, randomUUID());
    const again = { ...phone, authTime: now() + 2, issuedAt: now() + 2 };
    await peers.issue({ ...again, client: app }, person.id);
    const rows = (await store.list(person.id, again)).sessions;
    assert.equal(rows.length, 1); assert.equal(rows[0]!.receiptCount, 1);
    assert.equal((await store.end(person.id, again, rows[0]!.handle, { expectedState: rows[0]!.expectedState })).receiptCount, 1);
  } finally { await f.close(); }
});
