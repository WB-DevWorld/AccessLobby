import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationGroupsContract, handleApplicationGroupChange, parseApplicationGroups } from '../lib/application-groups';

const id = '11111111-1111-4111-8111-111111111111', group = '22222222-2222-4222-8222-222222222222', origin = 'https://app.example.test';
const app = (environment: string | null) => ({ id, clientId: 'example', name: 'Example', status: 'active', visibility: 'hidden', environment });

test('a malformed list is unknown, never empty', () => {
  const good = { contract: applicationGroupsContract, truncated: false, groups: [{ id: group, name: 'Shop', organization: null, applications: [app('test')] }], ungrouped: [{ ...app(null), organization: null }] };
  assert.equal(parseApplicationGroups(good)?.groups[0]?.applications[0]?.environment, 'test');
  for (const bad of [{ ...good, contract: 'other' }, { ...good, groups: [{ ...good.groups[0], applications: [app(null)] }] }, { ...good, ungrouped: [app(null)] }, { ...good, groups: undefined }]) {
    assert.equal(parseApplicationGroups(bad), null);
  }
});

test('each form makes one exact API call, and only a confirmed answer counts as saved', async () => {
  const send = async (fields: Record<string, string>, reply: () => Response = () => Response.json({ contract: applicationGroupsContract, saved: true }), from = origin) => {
    const calls: unknown[] = [];
    const response = await handleApplicationGroupChange(new Request(`${origin}/x`, { method: 'POST', headers: { origin: from }, body: new URLSearchParams(fields) }), origin,
      { hasSession: async () => true, api: async (path, init) => { calls.push([path, init.body]); return reply(); } });
    const location = response.headers.get('location');
    return [location ? new URL(location).searchParams.get('notice') : response.status, calls];
  };
  const place = { intent: 'place', applicationId: id, groupId: group, environment: 'test' };
  assert.deepEqual(await send({ intent: 'create', name: 'Shop', applicationId: id, environment: 'live' }), ['saved', [['/v1/application-groups', { name: 'Shop', applicationId: id, environment: 'live' }]]]);
  assert.deepEqual(await send({ intent: 'rename', name: 'Shop', groupId: group }), ['saved', [[`/v1/application-groups/${group}`, { name: 'Shop' }]]]);
  assert.deepEqual(await send(place), ['saved', [[`/v1/applications/${id}/group`, { groupId: group, environment: 'test' }]]]);
  assert.deepEqual(await send({ ...place, environment: 'out' }), ['saved', [[`/v1/applications/${id}/group`, { groupId: null, environment: null }]]]);
  for (const bad of [{ ...place, extra: '1' }, { ...place, applicationId: '../me' }, { intent: 'other' }]) assert.deepEqual(await send(bad), [400, []]);
  assert.deepEqual(await send(place, undefined, 'https://evil.test'), [403, []]);
  assert.equal((await send(place, () => Response.json({ error: 'application_group_owner_mismatch' }, { status: 409 })))[0], 'application_group_owner_mismatch');
  for (const lost of [() => Response.json({}), () => { throw new Error('down'); }]) assert.equal((await send(place, lost))[0], 'unavailable');
});
