import assert from 'node:assert/strict';
import test from 'node:test';
import { accountExportContract, accountExportFilename, handleAccountExport } from '../lib/account-export';

const origin = 'https://accesslobby.example.test';
const personId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const identity = { state: 'ready', person: { id: personId, status: 'active' } } as const;
const exportRequest = (query = '', method = 'GET') => new Request(`${origin}/identity/export${query}`, { method });
const body = { contract: accountExportContract, exportedAt: '2026-12-17T00:00:00.000Z', truncated: false, person: { id: personId, status: 'active' } };

test('download my data reads the API once and returns the person\'s own file as a private attachment', async () => {
  let calls = 0;
  const response = await handleAccountExport(exportRequest(), { getIdentity: async () => identity,
    api: async path => { calls++; assert.equal(path, '/v1/account/export'); return Response.json(body); } });
  assert.equal(calls, 1);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(await response.text()), body);
  assert.equal(response.headers.get('content-disposition'), `attachment; filename="${accountExportFilename}"`);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.match(response.headers.get('cache-control')!, /private.*no-store/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('download my data refuses other methods, extra query, missing sessions and a file for someone else', async () => {
  let calls = 0; const api = async () => { calls++; throw new Error('must not read'); };
  assert.equal((await handleAccountExport(exportRequest('', 'POST'), { getIdentity: async () => identity, api })).status, 405);
  assert.equal((await handleAccountExport(exportRequest('?personId=x'), { getIdentity: async () => identity, api })).status, 400);
  for (const state of ['signed-out', 'restricted', 'unavailable'] as const) {
    const result = await handleAccountExport(exportRequest(), { getIdentity: async () => ({ state }) as never, api });
    assert.equal(result.status, state === 'signed-out' ? 401 : state === 'restricted' ? 403 : 503);
    assert.match(result.headers.get('content-type')!, /text\/html/);
  }
  assert.equal(calls, 0);
  for (const [status, expected] of [[401, 401], [403, 403], [429, 429], [500, 502]] as const) {
    const result = await handleAccountExport(exportRequest(), { getIdentity: async () => identity,
      api: async () => Response.json({ error: 'private-upstream-error' }, { status }) });
    assert.equal(result.status, expected); assert(!(await result.text()).includes('private-upstream-error'));
  }
  const foreign = await handleAccountExport(exportRequest(), { getIdentity: async () => identity,
    api: async () => Response.json({ ...body, person: { id: '65a241a1-c81b-47ea-af18-20e4a434d2f8' } }) });
  assert.equal(foreign.status, 502);
  const wrongContract = await handleAccountExport(exportRequest(), { getIdentity: async () => identity,
    api: async () => Response.json({ ...body, contract: 'other' }) });
  assert.equal(wrongContract.status, 502);
});
