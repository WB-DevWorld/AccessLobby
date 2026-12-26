import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { parseDeviceNames, readDeviceNames } from '../lib/device-names';

const key = (sid: string) => createHash('sha256').update(sid).digest('hex');
// The shape Keycloak 26.8.4 answered with on 25 December 2026.
const answer = [{ os: 'Windows', osVersion: '10', device: 'Other', lastAccess: 1, current: true, mobile: false,
  sessions: [{ id: 'one', ipAddress: '127.0.0.1', browser: 'Edge/140.0.0', current: true, clients: [] }] },
{ os: 'Android', device: 'Pixel 9', mobile: true, sessions: [{ id: 'two', browser: 'Chrome Mobile/140.0' }, { id: 'three', browser: 'Other/Unknown' }] },
{ os: 'Other', device: 'Other', sessions: [{ id: 'four', browser: '<b>x</b>/1' }, { id: 5 }, null] }];

test('each sign-in is named by its browser and device, without addresses or versions', () => {
  assert.deepEqual([...parseDeviceNames(answer)], [[key('one'), 'Edge on Windows'], [key('two'), 'Chrome Mobile on Pixel 9'], [key('three'), 'Pixel 9']]);
  for (const value of [null, {}, [null], [{ sessions: 'x' }]]) assert.equal(parseDeviceNames(value).size, 0);
});

test('only the person’s own token is used, and no answer leaves devices unnamed', async () => {
  const calls: [string, unknown][] = [];
  const fetcher = (status: number, body: string) => (async (url: string, init: RequestInit) => { calls.push([url, init.headers]); return new Response(body, { status }); }) as unknown as typeof fetch;
  assert.equal((await readDeviceNames('https://iam.example.test/realms/x/', 'own', fetcher(200, JSON.stringify(answer)))).size, 3);
  assert.deepEqual(calls[0], ['https://iam.example.test/realms/x/account/sessions/devices', { authorization: 'Bearer own', accept: 'application/json' }]);
  assert.equal((await readDeviceNames('https://iam.example.test', null, fetcher(200, '[]'))).size, 0);
  assert.equal(calls.length, 1);
  for (const [status, body] of [[500, ''], [200, 'not json']] as const) assert.equal((await readDeviceNames('https://iam.example.test', 'own', fetcher(status, body))).size, 0);
});
