import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { authorityNoticeContract } from '../src/authority-events.js';
import { AuthorityNoticeEndpointStore, HttpsAuthorityTransport, authorityNoticesEnabled, isBlockedAddress, parseNoticeAddress,
  publicAddressesOnly, startAuthorityNoticeDelivery } from '../src/authority-notice-delivery.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const fails = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;
const live = { skip: !process.env.TEST_DATABASE_URL };

test('only public https addresses are accepted, and sending is off unless switched on exactly (DLV-001)', () => {
  assert.equal(parseNoticeAddress('https://shop.example.com/accesslobby/notices'), 'https://shop.example.com/accesslobby/notices');
  for (const bad of [undefined, 7, 'http://shop.example.com/n', 'https://shop.example.com:8443/n', 'https://user@shop.example.com/n',
    'https://127.0.0.1/n', 'https://[::1]/n', 'https://localhost/n', 'https://intranet/n', 'https://box.local/n', 'https://db.internal/n',
    'https://shop.example.com/n#x', `https://shop.example.com/${'a'.repeat(500)}`]) assert.equal(parseNoticeAddress(bad), null, String(bad));
  for (const [address, family] of [['10.1.2.3', 4], ['127.0.0.1', 4], ['169.254.169.254', 4], ['192.168.1.1', 4], ['172.20.0.5', 4],
    ['100.64.1.1', 4], ['::1', 6], ['fd00::1', 6], ['fe80::1', 6], ['::ffff:127.0.0.1', 6]] as const) assert.equal(isBlockedAddress(address, family), true, address);
  assert.equal(isBlockedAddress('93.184.215.14', 4), false);
  assert.deepEqual(['true', 'TRUE', '1', '', undefined].map(v => authorityNoticesEnabled(v)), [true, false, false, false, false]);
  assert.equal(startAuthorityNoticeDelivery({} as never, {}), false);
});

test('a checked name answers in the form the connection asked for (DLV-001)', () => {
  const open = [{ address: '93.184.215.14', family: 4 }, { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 }];
  const ask = (all: boolean, addresses = open) => {
    let answer: unknown[] = [];
    publicAddressesOnly((_host, _options, callback) => callback(null, addresses))('notices.example.com', { all }, (...values) => { answer = values; });
    return answer;
  };
  // Node's https asks for the list; a single address there ends in ERR_INVALID_IP_ADDRESS and nothing is ever sent.
  assert.deepEqual(ask(true), [null, open]);
  assert.deepEqual(ask(false), [null, '93.184.215.14', 4]);
  for (const all of [true, false]) assert.equal((ask(all, [...open, { address: '10.0.0.5', family: 4 }])[0] as NodeJS.ErrnoException).code, 'EBLOCKED');
});

test('managers set, replace and clear where notices go; the sender never reaches a private network (DLV-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const now = Math.floor(Date.now() / 1000), issuer = 'https://notices.fixture.invalid/realms/owned';
    const signIn = async () => {
      const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, administrator, stranger] = [await signIn(), await signIn(), await signIn()];
    const organization = await new OrganizationStore(pool).create(owner.id, 'Notices test company');
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [organization.id, administrator.id]);
    const { id: app } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'notices-app', name: 'Notices app',
      redirectUri: 'https://notices.example.test/callback', logoutUri: 'https://notices.example.test/', visibility: 'hidden', admission: 'grant_required', organizationId: organization.id });
    const store = new AuthorityNoticeEndpointStore(pool, () => false);

    const first = await store.detail(owner.id, app, owner.actor);
    assert.deepEqual([first.contract, first.sending, first.address, first.deliveries.waiting], ['accesslobby.authority-notice-endpoint.v0.1', false, null, 0]);
    await assert.rejects(store.detail(stranger.id, app, stranger.actor), fails(404, 'application_not_found'));
    await assert.rejects(store.set(owner.id, app, owner.actor, { url: 'https://notices.example.com/in' }), fails(409, 'application_not_active'));
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app]);
    for (const body of [{}, { url: 'http://x.example.com/in' }, { url: 'https://10.0.0.1/in' }, { url: null, extra: 1 }, null]) {
      await assert.rejects(store.set(owner.id, app, owner.actor, body), fails(400, 'invalid_notice_address'));
    }
    await assert.rejects(store.set(stranger.id, app, stranger.actor, { url: 'https://evil.example.com/in' }), fails(404, 'application_not_found'));

    const set = await store.set(administrator.id, app, administrator.actor, { url: 'https://notices.example.com/in' });
    assert.equal(set.address?.url, 'https://notices.example.com/in');
    assert.equal((await pool.query('SELECT 1 FROM authority_event_recipients WHERE application_id=$1', [app])).rowCount, 1, 'setting an address enrols the app');
    await store.set(owner.id, app, owner.actor, { url: 'https://notices.example.com/in' });
    const replaced = await store.set(owner.id, app, owner.actor, { url: 'https://hooks.example.com/accesslobby' });
    assert.equal(replaced.address?.url, 'https://hooks.example.com/accesslobby');
    const history = (await pool.query<{ url: string; ended: boolean; ended_by: string | null }>(
      'SELECT url,ended_at IS NOT NULL AS ended,ended_by FROM authority_notice_endpoints WHERE application_id=$1 ORDER BY set_at', [app])).rows;
    assert.deepEqual(history.map(r => [r.url, r.ended, r.ended_by]), [['https://notices.example.com/in', true, owner.id], ['https://hooks.example.com/accesslobby', false, null]]);
    await assert.rejects(pool.query('DELETE FROM authority_notice_endpoints WHERE application_id=$1', [app]), /only ends once/);
    await assert.rejects(pool.query("UPDATE authority_notice_endpoints SET url='https://other.example.com/x' WHERE application_id=$1 AND ended_at IS NULL", [app]), /only ends once/);

    // The sender resolves the name itself and refuses any private answer, so it cannot be pointed inside.
    const notice = { contract: authorityNoticeContract, eventId: randomUUID(), audience: app, stream: { kind: 'application' as const, id: app },
      revision: '1', kind: 'application.changed', recordedAt: new Date().toISOString() };
    const pointing = (address: string, family: 4 | 6) => new HttpsAuthorityTransport(pool, { timeoutMs: 2000,
      lookup: (_host, _options, callback) => callback(null, [{ address: '93.184.215.14', family: 4 }, { address, family }]) });
    assert.deepEqual(await pointing('127.0.0.1', 4).send(app, notice), { status: 'failed', reason: 'address_blocked' });
    assert.deepEqual(await pointing('169.254.169.254', 4).send(app, notice), { status: 'failed', reason: 'address_blocked' });
    assert.deepEqual(await pointing('fd00::1', 6).send(app, notice), { status: 'failed', reason: 'address_blocked' });

    const cleared = await store.set(owner.id, app, owner.actor, { url: null });
    assert.equal(cleared.address, null);
    assert.deepEqual(await new HttpsAuthorityTransport(pool).send(app, notice), { status: 'failed', reason: 'no_address' });
    const actions = (await pool.query<{ action: string }>("SELECT action FROM application_events WHERE application_id=$1 AND action LIKE 'application.notice_%' ORDER BY id", [app])).rows;
    assert.deepEqual(actions.map(r => r.action), ['application.notice_address_set', 'application.notice_address_set', 'application.notice_address_cleared']);
  } finally { await close(); }
});
