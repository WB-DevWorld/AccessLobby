import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { adminContract } from '../lib/admin-model';
import { loadOrganizationInspection } from '../lib/organization-inspection-data';
import { parseOrganizationInspection } from '../lib/organization-inspection';
import { parseSessionInspection } from '../lib/session-inspection-model';

test('native HTTP inspection replies cannot substitute a different person or organization', async () => {
  const person = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
  const organization = '28b72d01-8ac8-4afe-b75b-779c2ec09745';
  const other = '38b72d01-8ac8-4afe-b75b-779c2ec09745';
  const seen: string[] = [];
  let substitute = true;
  // The deliberately inconsistent upstream is a loopback response fixture,
  // not an exploit or a claim about live API/authorization behavior.
  const server = createServer((request, response) => {
    seen.push(request.url!);
    const value = request.url?.endsWith('/sessions')
      ? { contract: adminContract, person: { id: substitute ? other : person, protectedOperator: false }, sessions: [], nextCursor: null }
      : { contract: adminContract, organization: { id: substitute ? other : organization, name: 'Stored organization', status: 'active',
        createdByPersonId: person, createdAt: '2026-12-02T20:00:00.000Z', activeMemberCount: 1,
        activeOwnerCount: 1, totalMembershipCount: 1, totalInvitationCount: 0 } };
    const bytes = JSON.stringify(value);
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(bytes),
      'cache-control': 'private, no-store' });
    response.end(bytes);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = (path: string) => fetch(origin + path, { redirect: 'error', cache: 'no-store' });
  try {
    assert.equal(parseSessionInspection(await (await api(`/v1/admin/people/${person}/sessions`)).json(), person), null);
    const load = () => loadOrganizationInspection(organization, 'detail', undefined,
      value => parseOrganizationInspection(value, organization), api);
    assert.deepEqual(await load(), { state: 'unavailable' });
    substitute = false;
    assert.equal(parseSessionInspection(await (await api(`/v1/admin/people/${person}/sessions`)).json(), person)?.person.id, person);
    const valid = await load();
    assert.equal(valid.state, 'ready');
    assert(valid.state === 'ready' && valid.data.id === organization);
    assert.deepEqual(seen, [`/v1/admin/people/${person}/sessions`, `/v1/admin/organizations/${organization}`,
      `/v1/admin/people/${person}/sessions`, `/v1/admin/organizations/${organization}`]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
