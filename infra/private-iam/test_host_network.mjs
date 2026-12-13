import assert from 'node:assert/strict';
import test from 'node:test';
import { isNetworkChangeFailure, readHostNetwork, waitForStableHostNetwork } from './host-network.mjs';

function clock() {
  let t = 0;
  return { now: () => t, sleep: async ms => { t += ms; } };
}

test('tentative IPv6 addresses are counted from the kernel flags', async () => {
  const inet6 = [
    'fe800000000000000000000000000001 02 40 20 80 eth0',
    'fe800000000000000000000000000002 05 40 20 c0 veth1',
    'malformed line',
  ].join('\n');
  const value = await readHostNetwork({ interfaces: () => ({ lo: [{ family: 'IPv4', address: '127.0.0.1' }] }), readInet6: async () => inet6 });
  assert.equal(value.tentative, 1);
  assert.match(value.fingerprint, /lo\|IPv4\|127\.0\.0\.1/);
  const empty = await readHostNetwork({ interfaces: () => ({}), readInet6: async () => '' });
  assert.deepEqual(empty, { fingerprint: '', tentative: 0 });
});

test('the wait ends once addresses stop changing and none is tentative', async () => {
  const reads = [
    { fingerprint: 'a', tentative: 0 }, { fingerprint: 'a,b', tentative: 1 }, { fingerprint: 'a,b', tentative: 1 },
    { fingerprint: 'a,b', tentative: 0 }, { fingerprint: 'a,b', tentative: 0 }, { fingerprint: 'a,b', tentative: 0 },
    { fingerprint: 'a,b', tentative: 0 },
  ];
  const { now, sleep } = clock();
  let index = 0;
  const result = await waitForStableHostNetwork({ read: async () => reads[Math.min(index++, reads.length - 1)], now, sleep });
  assert.equal(result.stable, true);
  assert.equal(result.changes, 1);
  assert.equal(result.samples, 7);
  assert.equal(result.waitedMs, 3000);
});

test('the wait gives up without throwing when the host keeps changing', async () => {
  const { now, sleep } = clock();
  let index = 0;
  const result = await waitForStableHostNetwork({ read: async () => ({ fingerprint: String(index++), tentative: 0 }), now, sleep, timeoutMs: 2000 });
  assert.equal(result.stable, false);
  assert.equal(result.waitedMs, 2000);
});

test('only ERR_NETWORK_CHANGED counts as a network change', () => {
  assert.equal(isNetworkChangeFailure({ networkCodes: ['ERR_NETWORK_CHANGED'] }), true);
  assert.equal(isNetworkChangeFailure({ networkCodes: ['ERR_CONNECTION_RESET'] }), false);
  assert.equal(isNetworkChangeFailure(null), false);
});
