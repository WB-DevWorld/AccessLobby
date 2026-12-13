import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awaitDiscovery, DiscoveryUnavailable } from '../src/auth.js';
import { config } from '../src/config.js';

const issuer = 'https://identity.example/realms/first-party';
const good = () => new Response(JSON.stringify({ issuer, jwks_uri: `${issuer}/protocol/openid-connect/certs` }), { status: 200 });

function clock() {
  let at = 0;
  const sleeps: number[] = [];
  return { now: () => at, sleep: async (ms: number) => { sleeps.push(ms); at += ms; }, sleeps };
}

test('waits through refused connections and gateway errors, then starts', async () => {
  const time = clock();
  const answers: Array<() => Response> = [
    () => { throw new TypeError('fetch failed'); }, () => new Response('', { status: 404 }),
    () => new Response('', { status: 502 }), good];
  const events: Record<string, unknown>[] = [];
  const jwks = await awaitDiscovery(issuer, { waitMs: 180000, now: time.now, sleep: time.sleep,
    fetcher: (async () => answers.shift()!()) as typeof fetch, log: event => events.push(event) });
  assert.equal(jwks, `${issuer}/protocol/openid-connect/certs`);
  assert.deepEqual(time.sleeps, [1000, 2000, 4000]);
  assert.deepEqual(events.map(event => event.event), ['oidc.discovery_waiting', 'oidc.discovery_waiting', 'oidc.discovery_waiting', 'oidc.discovery_ready']);
  assert.equal(events[0].reason, 'OIDC discovery unavailable (TypeError)');
  assert.equal(events[1].reason, 'OIDC discovery unavailable (HTTP 404)');
  assert.equal(events[3].attempts, 4);
});

test('backs off to every 10 seconds and gives up at the deadline', async () => {
  const time = clock();
  let calls = 0;
  await assert.rejects(awaitDiscovery(issuer, { waitMs: 60000, now: time.now, sleep: time.sleep,
    fetcher: (async () => { calls++; return new Response('', { status: 503 }); }) as typeof fetch }), DiscoveryUnavailable);
  assert.deepEqual(time.sleeps, [1000, 2000, 4000, 8000, 10000, 10000, 10000, 10000, 5000]);
  assert.equal(calls, 10);
});

test('a wrong issuer is configuration and fails at once', async () => {
  const time = clock();
  await assert.rejects(awaitDiscovery(issuer, { waitMs: 180000, now: time.now, sleep: time.sleep,
    fetcher: (async () => new Response(JSON.stringify({ issuer: 'https://other.example', jwks_uri: 'https://other.example/certs' }))) as typeof fetch }),
  (error: Error) => !(error instanceof DiscoveryUnavailable) && /issuer mismatch/.test(error.message));
  await assert.rejects(awaitDiscovery(issuer, { waitMs: 180000, now: time.now, sleep: time.sleep,
    fetcher: (async () => new Response(JSON.stringify({ issuer, jwks_uri: 'https://keys.example/certs' }))) as typeof fetch }),
  /JWKS origin mismatch/);
  assert.deepEqual(time.sleeps, []);
});

test('zero wait tries exactly once', async () => {
  const time = clock();
  await assert.rejects(awaitDiscovery(issuer, { waitMs: 0, now: time.now, sleep: time.sleep,
    fetcher: (async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'EAI_AGAIN' }) }); }) as typeof fetch }),
  (error: Error) => error instanceof DiscoveryUnavailable && error.message === 'OIDC discovery unavailable (EAI_AGAIN)');
  assert.deepEqual(time.sleeps, []);
});

test('the wait is configurable and bounded', () => {
  const base = { OIDC_ISSUER: issuer, ALLOWED_CLIENT_IDS: 'accesslobby-web', DATABASE_URL: 'postgres://x', OIDC_API_AUDIENCE: 'accesslobby-api' };
  assert.equal(config(base).discoveryWaitSeconds, 180);
  assert.equal(config({ ...base, OIDC_DISCOVERY_WAIT_SECONDS: '0' }).discoveryWaitSeconds, 0);
  assert.equal(config({ ...base, OIDC_DISCOVERY_WAIT_SECONDS: '900' }).discoveryWaitSeconds, 900);
  for (const bad of ['901', '-1', '1.5', 'soon', ''])
    assert.throws(() => config({ ...base, OIDC_DISCOVERY_WAIT_SECONDS: bad }), /OIDC_DISCOVERY_WAIT_SECONDS/);
});
