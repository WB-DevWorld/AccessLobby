import assert from 'node:assert/strict';
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { jwtVerify } from 'jose';
import type { Pool } from 'pg';
import { limitClass, limited, permissionUrl, recordedPermission, serviceConfig, startService } from '../src/external-sign-in-service.js';
import { signInKeys, signingKeyDays } from '../src/external-sign-in-keys.js';
import { OperatorError } from '../src/operators.js';
import { DEFAULT_REQUEST_BUDGET_CONFIG, RequestBudgets } from '../src/request-budget.js';
import { externalFixture } from './external-sign-in-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const env = { OUTSIDE_APPS_ENABLED: 'true', DATABASE_URL: 'postgres://api@db/accesslobby', OUTSIDE_SIGN_IN_ORIGIN: 'https://apps.example.test',
  OIDC_ISSUER: 'https://iam.example.test/realms/accesslobby-first-party', WEB_BASE_URL: 'https://web.example.test', OUTSIDE_SIGN_IN_KEYS_FILE: '/keys/keys.json' };
const temporary = async (run: (path: string) => Promise<void>) => {
  const directory = mkdtempSync(join(tmpdir(), 'outside-keys-'));
  try { await run(join(directory, 'keys.json')); } finally { rmSync(directory, { recursive: true }); }
};

test('the service refuses to start unless the switch is exactly true and every address is exact (EXT-002)', () => {
  assert.equal(serviceConfig(env).port, 3002);
  for (const value of [undefined, '', 'TRUE', '1', 'yes', ' true']) assert.throws(() => serviceConfig({ ...env, OUTSIDE_APPS_ENABLED: value }), /switched off/);
  for (const bad of [{ OUTSIDE_SIGN_IN_ORIGIN: 'http://apps.example.test' }, { OUTSIDE_SIGN_IN_ORIGIN: 'https://apps.example.test/' }, { OUTSIDE_SIGN_IN_ORIGIN: 'https://apps.example.test/x' },
    { WEB_BASE_URL: undefined }, { OIDC_ISSUER: 'https://iam.example.test/' }, { OUTSIDE_SIGN_IN_KEYS_FILE: '' }, { DATABASE_URL: '' }, { PORT: '0' }, { PORT: '70000' }]) {
    assert.throws(() => serviceConfig({ ...env, ...bad }), JSON.stringify(bad));
  }
});

test('keys are made once, private to the service, and the next key is published before it signs', () => temporary(async path => {
  const day = 86_400_000, start = Date.now(), first = await signInKeys(path, start);
  assert.deepEqual(await signInKeys(path, start + (signingKeyDays - 1) * day), first);
  const second = await signInKeys(path, start + signingKeyDays * day);
  assert.equal(second.jwks.keys[0]!.kid, first.jwks.keys[1]!.kid);
  assert.equal(second.jwks.keys[2]!.kid, first.jwks.keys[0]!.kid);
  assert.equal(second.cookieKeys[1], first.cookieKeys[0]);
  assert.deepEqual(await signInKeys(path, start + (signingKeyDays + 1) * day), second);
  const file = openSync(path, 'r'), mode = fstatSync(file).mode & 0o777, good = readFileSync(file, 'utf8');
  closeSync(file);
  assert.equal(mode, 0o600);
  for (const [index, damaged] of ['', '{}', 'null', good.replace('RS256', 'none')].entries()) {
    const other = `${path}.damaged-${index}`;
    writeFileSync(other, damaged, { flag: 'wx' });
    await assert.rejects(signInKeys(other), /invalid_outside_sign_in_keys/);
    assert.equal(readFileSync(other, 'utf8'), damaged);
  }
}));

test('the permission page opens through the website sign-in, and only that page is named', () => {
  const url = new URL(permissionUrl('https://web.example.test')('99999999-9999-4999-8999-999999999999', 'abcdefghij'));
  assert.equal(url.origin + url.pathname, 'https://web.example.test/auth/login');
  assert.deepEqual([...url.searchParams], [['returnTo', '/apps/sharing/99999999-9999-4999-8999-999999999999/sign_in?continue=abcdefghij']]);
});

test('a refusal by the permission records releases nothing, and a failure is not hidden', async () => {
  const from = (error: Error) => recordedPermission({ release: async () => { throw error; } })('person', 'app');
  assert.deepEqual(await from(new OperatorError(403, 'identity_suspended')), { state: 'app_unavailable', name: false, email: false });
  await assert.rejects(from(new Error('database down')), /database down/);
});

test('one address runs out alone, browser steps and app calls are counted apart, and keys stay readable', async () => {
  const budgets = new RequestBudgets({ ...DEFAULT_REQUEST_BUDGET_CONFIG, limits: { ...DEFAULT_REQUEST_BUDGET_CONFIG.limits,
    'auth-resolution': { capacity: 2, refillPerMinute: 1 }, capability: { capacity: 1, refillPerMinute: 1 } } });
  const server = createServer(limited((_request, response) => { response.end('through'); }, { query: async () => ({}) } as unknown as Pool, budgets));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const get = (path: string, from: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers: { 'cf-connecting-ip': from } });
  try {
    assert.equal((await get('/auth?client_id=a', '203.0.113.1')).status, 200);
    assert.equal((await get('/interaction/abcdefghij/permission', '203.0.113.1')).status, 200);
    const refused = await get('/auth', '203.0.113.1');
    assert.equal(refused.status, 429);
    assert(Number(refused.headers.get('retry-after')) >= 1);
    assert.equal((await get('/auth', '203.0.113.2')).status, 200);
    assert.equal((await get('/token', '203.0.113.1')).status, 200);
    assert.equal((await get('/me', '203.0.113.1')).status, 429);
    for (let n = 0; n < 4; n++) assert.equal((await get('/jwks', '203.0.113.1')).status, 200);
    assert.equal(await (await get('/health', '203.0.113.1')).text(), 'ok');
    assert.equal(limitClass('/accesslobby-signed-out'), null);
    // The library also answers these spellings, so each must count (EXT-003).
    for (const path of ['/ME', '/me/', '/Me?x=1', 'http://elsewhere.test/me', '/TOKEN', '/token/revocation']) assert.equal(limitClass(path), 'capability', path);
    for (const path of ['/AUTH', '/auth/abc', '/Session/end', 'http://elsewhere.test/auth', '/nothing', '//', '']) assert.equal(limitClass(path), 'auth-resolution', path);
  } finally { server.closeAllConnections(); server.close(); }
});

test('the whole journey with real permission records: ask, allow, come back, stop, be told', live, () => externalFixture(async f => {
  const records = await f.recorded(), shop = await records.company('Shop'), clinic = await records.company('Clinic'), browser = f.browser();
  const asked = await browser.signIn(shop, { scope: 'openid profile email' });
  assert.equal(asked.landed.pathname, `/apps/sharing/${shop.id}/sign_in`);
  const person = await records.person(), back = (query: URLSearchParams) => `${f.service.origin}/interaction/${query.get('continue')}/permission`;
  await person.answer(shop.id, 'allowed', false, true);
  const landed = new URL((await browser.follow(back(asked.query))).url);
  const seen = await f.complete(shop, { query: landed.searchParams, verifier: asked.verifier });
  assert.equal(seen.userInfo.email, f.ama.email);
  assert(!('name' in seen.userInfo));
  // The answer is remembered, for that app only.
  assert((await browser.signIn(shop)).query.get('code'));
  const other = await browser.signIn(clinic);
  assert.equal(other.landed.pathname, `/apps/sharing/${clinic.id}/sign_in`);
  await person.answer(clinic.id, 'refused');
  assert.equal(new URL((await browser.follow(back(other.query))).url).searchParams.get('error'), 'access_denied');

  await person.withdraw(shop.id);
  assert.equal((await f.userinfo(seen.accessToken)).status, 401);
  assert.deepEqual(await f.endings.run(), { told: 1, failed: 0 });
  assert.equal((await jwtVerify(f.ended.get(shop.clientId)!, f.keys, { audience: shop.clientId })).payload.sid, seen.idToken.sid);
  assert.equal((await browser.signIn(shop)).landed.pathname, `/apps/sharing/${shop.id}/sign_in`);
}));

test('the started service publishes its own issuer and keys, and stops cleanly', live, () => temporary(async path => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  const issuer = `http://127.0.0.1:${port}`;
  const service = await startService(serviceConfig({ ...env, DATABASE_URL: process.env.TEST_DATABASE_URL, OUTSIDE_SIGN_IN_ORIGIN: issuer, OUTSIDE_SIGN_IN_KEYS_FILE: path, PORT: String(port) }));
  try {
    assert.equal(await (await fetch(`${issuer}/health`)).text(), 'ok');
    assert.equal((await (await fetch(`${issuer}/.well-known/openid-configuration`)).json() as { issuer: string }).issuer, issuer);
    const { keys } = await (await fetch(`${issuer}/jwks`)).json() as { keys: Record<string, unknown>[] };
    assert.equal(keys.length, 2);
    assert(keys.every(key => !('d' in key)));
  } finally { await service.stop(); }
}));
