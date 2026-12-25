import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { authorityNoticeEndpointContract, handleAuthorityNoticeChange, parseAuthorityNoticeSettings } from '../lib/authority-notices';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://app.example.test';
const payload = { contract: authorityNoticeEndpointContract, application: { id, clientId: 'example', name: 'Example app' }, sending: false,
  address: { url: 'https://shop.example.com/accesslobby/notices', setAt: '2026-12-25T10:00:00.000Z' },
  deliveries: { waiting: 2, delivered: 5, stopped: 0, lastProblem: 'recipient_timeout' } };

test('notice settings for another app or with an unsafe address are not shown (DLV-001)', () => {
  assert.equal(parseAuthorityNoticeSettings(payload, id)?.address?.url, 'https://shop.example.com/accesslobby/notices');
  assert.equal(parseAuthorityNoticeSettings({ ...payload, address: null }, id)?.address, null);
  assert.equal(parseAuthorityNoticeSettings(payload, '22222222-2222-4222-8222-222222222222'), null);
  for (const change of [{ sending: 'no' }, { address: { url: 'javascript:alert(1)', setAt: payload.address.setAt } }, { address: { url: 'http://x.example.com/', setAt: payload.address.setAt } },
    { deliveries: { ...payload.deliveries, waiting: -1 } }, { deliveries: { ...payload.deliveries, lastProblem: '<b>' } }, { contract: 'other' }]) {
    assert.equal(parseAuthorityNoticeSettings({ ...payload, ...change }, id), null);
  }
});

const send = async (fields: [string, string][], reply: () => Response = () => Response.json(payload), options: { origin?: string; signedIn?: boolean } = {}) => {
  const calls: { path: string; body: object }[] = [];
  const response = await handleAuthorityNoticeChange(new Request(`${origin}/apps/manage/${id}/notices/action`, { method: 'POST', body: new URLSearchParams(fields),
    headers: { origin: options.origin ?? origin } }), origin, id, { hasSession: async () => options.signedIn ?? true,
    api: async (path, init) => { calls.push({ path, body: init.body }); return reply(); } });
  return { status: response.status, location: response.headers.get('location'), notice: new URL(response.headers.get('location') ?? origin).searchParams.get('notice'), calls };
};

test('saving and removing an address reach one route; refusals, lost answers and unsafe requests are told apart', async () => {
  const path = `/v1/applications/${id}/authority-notices`;
  const saved = await send([['intent', 'save'], ['url', ' https://shop.example.com/accesslobby/notices ']]);
  assert.deepEqual([saved.status, saved.notice, saved.calls], [303, 'saved', [{ path, body: { url: 'https://shop.example.com/accesslobby/notices' } }]]);
  const cleared = await send([['intent', 'clear']], () => Response.json({ ...payload, address: null }));
  assert.deepEqual([cleared.notice, cleared.calls], ['cleared', [{ path, body: { url: null } }]]);
  assert.equal((await send([['intent', 'save'], ['url', 'http://x']], () => Response.json({ error: 'invalid_notice_address' }, { status: 400 }))).notice, 'invalid_notice_address');
  assert.equal((await send([['intent', 'clear']], () => Response.json({ error: 'odd' }, { status: 500 }))).notice, 'unavailable');
  assert.equal((await send([['intent', 'clear']], () => { throw new Error('lost'); })).notice, 'unavailable');
  assert.deepEqual((await send([['intent', 'clear']], undefined, { origin: 'https://other.example.test' })).calls, []);
  for (const fields of [[['intent', 'save']], [['intent', 'clear'], ['url', 'https://x.example.com/']], [['intent', 'other']], [['intent', 'clear'], ['intent', 'clear']]] as [string, string][][]) {
    const refused = await send(fields);
    assert.deepEqual([refused.status, refused.calls], [400, []]);
  }
  const signedOut = await send([['intent', 'clear']], undefined, { signedIn: false });
  assert.deepEqual([signedOut.status, signedOut.calls], [303, []]);
});

test('the notices page is a place to come back to after signing in', () => {
  assert.equal(accountLoginReturn(`/apps/manage/${id}/notices`), `/apps/manage/${id}/notices`);
  assert.equal(accountLoginReturn(`/organizations/${id}/notices`), null);
  assert.equal(accountLoginDestination(`/apps/manage/${id}/notices`), 'the app’s access change notices');
});
