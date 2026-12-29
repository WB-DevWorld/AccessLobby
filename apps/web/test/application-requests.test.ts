import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationRequestsContract, handleApplicationRequestEmail, parseApplicationRequests } from '../lib/application-requests';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://accesslobby.example.test', at = '2026-12-28T10:00:00.000Z';
const email = { available: true, sending: true, address: null as string | null, failedAt: null as string | null };
const answer = (change: object = {}, address: string | null = null) => ({ contract: applicationRequestsContract, truncated: false,
  applications: [{ id, name: 'Stock room', people: 2, services: 0, oldestAt: at }], email: { ...email, address }, ...change });

test('NOTE-002: only a complete answer is shown', () => {
  assert.equal(parseApplicationRequests(answer())?.applications[0]?.people, 2);
  assert.deepEqual(parseApplicationRequests(answer({ applications: [] }))?.applications, []);
  for (const change of [{ contract: 'other' }, { truncated: undefined }, { applications: null }, { email: null }, { email: { ...email, sending: 'yes' } }, { email: { ...email, failedAt: at } },
    ...[{ id: 'x' }, { people: 0 }, { people: -1, services: 3 }, { services: '1' }, { oldestAt: 'soon' }, { name: '' }].map(row => ({ applications: [{ ...answer().applications[0], ...row }] }))]) {
    assert.equal(parseApplicationRequests(answer(change)), null, JSON.stringify(change));
  }
});

test('NOTE-002: the email form sends one exact choice and says only what is known', async () => {
  const calls: unknown[] = [];
  const send = async (body: string, reply: () => Response, from = origin, signedIn = true) => handleApplicationRequestEmail(new Request(`${origin}/apps/manage/requests/email`,
    { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body }), origin,
  { hasSession: async () => signedIn, api: async (path, init) => { calls.push([path, init.body]); return reply(); } });
  const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
  const on = () => Response.json(answer({}, 'a@example.test')), off = () => Response.json(answer());
  assert.equal(notice(await send('email=on', on)), 'email_on');
  assert.equal(notice(await send('email=off', off)), 'email_off');
  assert.deepEqual(calls, [['/v1/application-requests/email', { on: true }], ['/v1/application-requests/email', { on: false }]]);
  assert.equal(notice(await send('email=off', on)), 'unavailable', 'an answer that says otherwise is no success');
  assert.equal(notice(await send('email=on', () => Response.json({ error: 'confirmed_email_required' }, { status: 409 }))), 'confirmed_email_required');
  assert.equal(notice(await send('email=on', () => Response.json({ error: 'email_on' }, { status: 409 }))), 'unavailable');
  assert.equal(notice(await send('email=on', () => { throw new Error('lost'); })), 'unavailable');
  const before = calls.length;
  assert.equal((await send('email=on', on, 'https://other.example.test')).status, 403);
  for (const body of ['', 'email=yes', 'email=on&address=else%40example.test', 'email=on&email=off']) assert.equal((await send(body, on)).status, 400, body);
  await send('email=on', on, origin, false);
  assert.equal(calls.length, before);
});
