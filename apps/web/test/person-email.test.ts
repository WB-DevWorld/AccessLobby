import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminContract, type AdminAccess } from '../lib/admin-model';
import { handlePersonEmailLookup } from '../lib/person-email-action';

const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745', origin = 'https://accesslobby.example.test';
const access: AdminAccess = { contract: adminContract, roles: ['identity_operator'],
  capabilities: { read: true, reviewApplications: false, managePeople: true, activateApplications: false } };
const request = (body = 'email=ama%40example.test', from = origin) => new Request(`${origin}/admin/people/email`,
  { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body });
const run = async (status: number, body: object, input = request(), allowed: AdminAccess = access) => {
  const sent: { path: string; body: object }[] = [];
  const response = await handlePersonEmailLookup(input, origin, { getAccess: async () => ({ state: 'ready', access: allowed }),
    api: async (path, init) => { sent.push({ path, body: init.body }); return Response.json(body, { status }); } });
  return { status: response.status, location: response.headers.get('location'), sent };
};

test('a found person opens at once, and the address never enters a link', async () => {
  const found = await run(200, { contract: adminContract, personId: id });
  assert.equal(found.location, `${origin}/admin/people/${id}`);
  assert.deepEqual(found.sent, [{ path: '/v1/admin/people/email-lookup', body: { email: 'ama@example.test' } }]);
  for (const [status, body, notice] of [[200, { contract: adminContract, personId: null }, 'no_match'], [400, { error: 'invalid_person_email' }, 'invalid_person_email'],
    [429, { error: 'person_email_lookup_limit' }, 'person_email_lookup_limit'], [503, {}, 'unavailable'], [200, { personId: id }, 'unavailable']] as const) {
    assert.equal((await run(status, body)).location, `${origin}/admin/people?notice=${notice}`);
  }
});

test('another origin, a reader and a changed form send nothing', async () => {
  const reader: AdminAccess = { ...access, capabilities: { ...access.capabilities, managePeople: false } };
  for (const refused of [await run(200, {}, request(undefined, 'https://other.example')), await run(200, {}, request(), reader),
    await run(200, {}, request('email=a%40b.test&email=c%40d.test')), await run(200, {}, request('email=a%40b.test&all=1'))]) {
    assert(refused.status >= 400); assert.deepEqual(refused.sent, []);
  }
});
