import assert from 'node:assert/strict';
import test from 'node:test';
import { adminContract, type AdminAccess } from '../lib/admin-model';
import { applicationLogoContract, handleApplicationLogo, maximumLogoBytes, parseApplicationLogo, publishedApplicationLogo } from '../lib/application-logo';

const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745', origin = 'https://accesslobby.example.test', page = `${origin}/admin/applications/${id}/logo`;
const access: AdminAccess = { contract: adminContract, roles: ['application_operator'],
  capabilities: { read: true, reviewApplications: false, managePeople: false, activateApplications: true } };
const image = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(60)]);
const detail = (png: string | null) => ({ contract: applicationLogoContract, application: { id, clientId: 'logo-fixture', name: 'Logo fixture' },
  logo: { png, version: 'a'.repeat(64), updatedAt: '2026-12-12T16:00:00.000Z', reference: 'issue:logo' }, canManage: true });
function request(change: Record<string, string | Blob> = {}, from = origin) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ intent: 'save', expectedVersion: '0'.repeat(64), reference: 'issue:logo', logo: new File([image], 'logo.png'), ...change })) {
    if (!(change.intent === 'remove' && key === 'logo')) form.append(key, value);
  }
  return new Request(`${page}/action`, { method: 'POST', headers: { origin: from }, body: form });
}
const ready = async () => ({ state: 'ready' as const, access });
const location = (response: Response) => response.headers.get('location');

test('a saved or removed logo forwards exact bytes and reports only a confirmed result', async () => {
  const calls: { path: string; init: { method: string; body: object } }[] = [];
  const api = async (path: string, init: { method: string; body: object }) => {
    calls.push({ path, init }); return Response.json(detail((init.body as { png: string | null }).png));
  };
  assert.equal(location(await handleApplicationLogo(request(), origin, id, { getAccess: ready, api })), `${page}?notice=saved`);
  assert.equal(location(await handleApplicationLogo(request({ intent: 'remove' }), origin, id, { getAccess: ready, api })), `${page}?notice=removed`);
  assert.deepEqual(calls.map(call => call.init.body), [image.toString('base64'), null].map(png => ({ png, expectedVersion: '0'.repeat(64), reference: 'issue:logo' })));
  const answered = (reply: Response) => handleApplicationLogo(request(), origin, id, { getAccess: ready, api: async () => reply });
  assert.equal(location(await answered(Response.json(detail(null)))), `${page}?notice=unavailable`);
  assert.equal(location(await answered(Response.json({ error: 'invalid_application_logo_size' }, { status: 400 }))), `${page}?notice=invalid_application_logo_size`);
});

test('cross-origin, unauthorized, oversized and malformed uploads never reach the API', async () => {
  let writes = 0;
  const api = async () => { writes++; return Response.json(detail(null)); };
  const run = (value: Request, getAccess: typeof ready = ready) => handleApplicationLogo(value, origin, id, { getAccess, api });
  assert.equal((await run(request({}, 'https://other.example'))).status, 403);
  assert.equal((await run(request(), (async () => ({ state: 'ready', access: { ...access, capabilities: { ...access.capabilities, activateApplications: false } } })) as typeof ready)).status, 403);
  for (const change of [{ extra: 'x' }, { intent: 'other' }, { expectedVersion: '0' }, { reference: 'free form notes' }] as Record<string, string>[]) assert.equal((await run(request(change))).status, 400);
  for (const size of [0, maximumLogoBytes + 1]) {
    assert.equal(location(await run(request({ logo: new File([new Uint8Array(size)], 'logo.png') }))), `${page}?notice=invalid_application_logo`);
  }
  const huge = new Request(`${page}/action`, { method: 'POST', body: new Uint8Array(9 * maximumLogoBytes),
    headers: { origin, 'content-type': 'multipart/form-data; boundary=x' } });
  assert.equal(location(await run(huge)), `${page}?notice=invalid_application_logo`);
  assert.equal(writes, 0);
});

test('logo details accept only PNG data', () => {
  assert.equal(parseApplicationLogo(detail(image.toString('base64')))?.logo.png, image.toString('base64'));
  for (const png of ['PHN2Zz4=', 'iVBORw0KGgo"onerror="x', 5]) assert.equal(parseApplicationLogo(detail(png as string)), null);
});

test('the public image route serves only PNG and hides upstream failures', async t => {
  const replies: Record<string, Response> = { good: new Response(image, { headers: { 'content-type': 'image/png' } }),
    none: new Response(null, { status: 404 }), html: new Response('<p>', { headers: { 'content-type': 'text/html' } }) };
  t.mock.method(globalThis, 'fetch', async (url: string) => replies[url.split('/').at(-1)!] ?? Promise.reject(new Error('down')));
  const good = await publishedApplicationLogo('good', 'http://api');
  assert.equal(good.headers.get('content-type'), 'image/png'); assert.deepEqual(Buffer.from(await good.arrayBuffer()), image);
  assert.deepEqual(await Promise.all(['none', 'html', 'down', '../me', 'A'].map(async name => (await publishedApplicationLogo(name, 'http://api')).status)), [404, 503, 503, 404, 404]);
});
