import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationConnectionStore, connectionChecks, ConnectionSignals, type SignalRecord } from '../src/application-connection.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const at = Date.parse('2026-12-22T12:00:00Z'), hour = 3_600_000, day = 24 * hour;
const ago = (ms: number) => ({ accepted: new Date(at - ms), refused: null, code: null });
const refusedAgo = (ms: number, code: string, accepted: number | null = null) => ({ accepted: accepted === null ? null : new Date(at - accepted), refused: new Date(at - ms), code });
const states = (signals: SignalRecord, app = {}) => Object.fromEntries(connectionChecks({ active: true, domainProvedAt: new Date(at), signOutNotice: false, ...app }, signals, at)
  .map(check => [check.id, check.state]));

test('connection checks tell a gap from something that has simply not happened', () => {
  assert.deepEqual(states({}), { active: 'working', domain: 'working', identity: 'not_seen', entry: 'not_seen', receipt: 'not_seen',
    session_check: 'not_seen', sign_out: 'not_seen', sign_out_notice: 'not_registered' });
  assert.deepEqual(states({}, { active: false, domainProvedAt: null, signOutNotice: true }), { active: 'attention', domain: 'not_seen', identity: 'not_seen',
    entry: 'not_seen', receipt: 'not_seen', session_check: 'not_seen', sign_out: 'not_seen', sign_out_notice: 'registered' });
  const working = { identity: ago(hour), entry: ago(hour), receipt: ago(hour), session_check: ago(hour / 2), sign_out: ago(5 * day) };
  assert.ok(!Object.values(states(working)).includes('attention'));
  // Signs people in without ever asking about entry or a receipt.
  assert.deepEqual([states({ identity: ago(hour) }).entry, states({ identity: ago(hour) }).receipt], ['attention', 'attention']);
  // Used to ask, then stopped.
  assert.equal(states({ ...working, entry: ago(3 * day) }).entry, 'attention');
  assert.equal(states({ ...working, session_check: ago(3 * day) }).session_check, 'attention');
  // A receipt just issued has no check due yet.
  assert.equal(states({ ...working, receipt: ago(60_000), session_check: undefined }).session_check, 'not_seen');
  assert.equal(states({ ...working, receipt: ago(2 * hour), session_check: undefined }).session_check, 'attention');
});

test('refusing a person who may not enter is the rule working, while a receipt that cannot be made is a fault', () => {
  assert.equal(states({ identity: ago(hour), entry: refusedAgo(hour, 'application_entry_denied') }).entry, 'working');
  assert.equal(states({ identity: ago(hour), receipt: refusedAgo(hour, 'invalid_peer_session', day) }).receipt, 'working');
  assert.equal(states({ identity: ago(hour), receipt: refusedAgo(hour, 'session_receipt_unavailable', day) }).receipt, 'attention');
});

test('an app\'s managers see its recorded connection, and nobody else does', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const now = Math.floor(Date.now() / 1000), issuer = 'https://connection.fixture.invalid/realms/owned';
    const signIn = async () => {
      const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, administrator, stranger] = [await signIn(), await signIn(), await signIn()];
    const organization = await new OrganizationStore(pool).create(owner.id, 'Connection test company');
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [organization.id, administrator.id]);
    const app = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'connection-app', name: 'Connection app',
      redirectUri: 'https://connection.example.test/callback', logoutUri: 'https://connection.example.test/', visibility: 'discoverable',
      admission: 'authenticated_open', organizationId: organization.id });
    const store = new ApplicationConnectionStore(pool);
    const stateOf = async (id: string) => (await store.detail(owner.id, app.id, owner.actor)).checks.find(check => check.id === id)!;
    assert.deepEqual([(await stateOf('active')).state, (await stateOf('domain')).state], ['attention', 'not_seen']);
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),origin_verified_host='_accesslobby-verify.connection.example.test',review_reference='test:connection' WHERE id=$1", [app.id]);
    assert.deepEqual([(await stateOf('active')).state, (await stateOf('domain')).state], ['working', 'working']);

    let clock = at;
    const signals = new ConnectionSignals(pool, () => clock);
    const accepted = async () => (await pool.query("SELECT last_accepted_at,last_refused_code FROM application_connection_signals WHERE application_id=$1 AND signal='entry'", [app.id])).rows[0];
    signals.accepted('connection-app', 'entry'); await signals.settled();
    const first = await accepted();
    signals.accepted('connection-app', 'entry'); await signals.settled();
    assert.deepEqual(await accepted(), first, 'a second use within a minute writes nothing');
    clock += 61_000;
    signals.accepted('connection-app', 'entry'); signals.refused('connection-app', 'entry', 'application_entry_denied'); await signals.settled();
    const second = await accepted();
    assert.ok(second.last_accepted_at > first.last_accepted_at);
    assert.equal(second.last_refused_code, 'application_entry_denied');
    signals.accepted('unknown-app', 'entry'); signals.accepted('accesslobby-web', 'entry'); signals.refused('connection-app', 'entry', 'Not a code!'); await signals.settled();
    assert.equal((await pool.query('SELECT 1 FROM application_connection_signals')).rowCount, 1);

    const entry = await stateOf('entry');
    assert.deepEqual([entry.state, entry.lastRefusal?.code], ['working', 'application_entry_denied']);
    const seen = await store.detail(administrator.id, app.id, administrator.actor);
    assert.deepEqual(Object.keys(seen).sort(), ['application', 'checkedAt', 'checks', 'contract', 'recordedSince']);
    await assert.rejects(store.detail(stranger.id, app.id, stranger.actor), (error: unknown) => error instanceof ApplicationError && error.status === 404);
    await assert.rejects(store.detail(owner.id, app.id, { ...owner.actor, client: 'connection-app' }), (error: unknown) => error instanceof ApplicationError && error.status === 403);
  } finally { await close(); }
});

test('a failed recording never reaches the request, and is tried again', async () => {
  let calls = 0;
  const pool = { query: async () => { calls++; throw new Error('down'); } };
  const signals = new ConnectionSignals(pool as never, () => at), warn = console.warn;
  console.warn = () => {};
  try {
    signals.accepted('connection-app', 'identity'); await signals.settled();
    signals.accepted('connection-app', 'identity'); await signals.settled();
  } finally { console.warn = warn; }
  assert.equal(calls, 2);
});
