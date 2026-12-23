import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationSupportContract, handleApplicationSupportChange, parseApplicationSupport, publicApplicationSupport, publicApplicationSupportContract } from '../lib/application-support';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://app.example.test';
const payload = (contact: string | null) => ({ contract: applicationSupportContract, application: { id, clientId: 'example', name: 'Example app' }, siteHost: 'app.shop.com',
  contact, version: 1, updatedAt: '2026-12-22T10:00:00.000Z', hidden: false, canChange: true });

test('the public help page shows only a safe contact for the app that was asked for', async () => {
  process.env.API_INTERNAL_URL = 'http://api.test';
  const read = (body: object, status = 200) => publicApplicationSupport('example', async () => Response.json(body, { status }));
  const good = { contract: publicApplicationSupportContract, clientId: 'example', name: 'Example app', contact: 'mailto:help@shop.com' };
  assert.deepEqual(await read(good), { name: 'Example app', contact: 'mailto:help@shop.com' });
  assert.deepEqual(await read({ ...good, contact: 'javascript:alert(1)' }), { name: 'Example app', contact: null });
  assert.equal(await read({ ...good, clientId: 'other' }), null);
  assert.equal(await read({ error: 'application_not_found' }, 404), null);
  assert.equal(await publicApplicationSupport('../v1/me', async () => { throw new Error('must not be called'); }), null);
});

test('a typed address is saved as a contact, an unsafe one is refused before the API, and only the exact result counts as saved', async () => {
  assert.equal(parseApplicationSupport(payload('javascript:alert(1)'), id), null);
  const send = async (contact: string, reply: () => Response) => {
    const bodies: object[] = [];
    const response = await handleApplicationSupportChange(new Request(`${origin}/x`, { method: 'POST', headers: { origin }, body: new URLSearchParams({ contact, expectedVersion: '1' }) }),
      origin, id, { hasSession: async () => true, api: async (_path, init) => { bodies.push(init.body); return reply(); } });
    return [new URL(response.headers.get('location')!).searchParams.get('notice'), bodies];
  };
  assert.deepEqual(await send('help@shop.com', () => Response.json(payload('mailto:help@shop.com'))), ['saved', [{ contact: 'mailto:help@shop.com', expectedVersion: 1 }]]);
  assert.deepEqual(await send('', () => Response.json(payload(null))), ['saved', [{ contact: null, expectedVersion: 1 }]]);
  assert.deepEqual(await send('http://shop.com', () => Response.json(payload(null))), ['invalid_application_support', []]);
  assert.equal((await send('help@shop.com', () => Response.json(payload(null))))[0], 'unavailable');
  assert.equal((await send('help@shop.com', () => Response.json({ error: 'application_support_changed' }, { status: 409 })))[0], 'application_support_changed');
});
