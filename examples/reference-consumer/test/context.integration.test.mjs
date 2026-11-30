import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { listenOnClaimedPort } from './claimed-port.mjs';

const personId = '76257b81-2222-4444-aaaa-638fa68c529c';
const orgId = '19d98b15-3333-4444-bbbb-7dad53c3fc97';
const appId = 'a578d4dc-4444-4444-8888-0231d5902d14';
const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const responseJson = (response, body, status = 200) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};

test('peer selection checks live membership while resource access still needs its own grant', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
  let upstreamOrigin, nonce, membership = true, available = true, entry = 'denied', pauseMembership;
  const upstream = createServer(async (request, response) => {
    try { await routeUpstream(request, response); }
    catch { if (!response.headersSent) responseJson(response, { error: 'fixture_failure' }, 500); else response.destroy(); }
  });
  const routeUpstream = async (request, response) => {
    const path = new URL(request.url, upstreamOrigin).pathname;
    const issuer = `${upstreamOrigin}/realms/accesslobby-first-party`;
    if (path.endsWith('/.well-known/openid-configuration')) return responseJson(response, {
      issuer,
      authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
      token_endpoint: `${issuer}/protocol/openid-connect/token`,
      jwks_uri: `${issuer}/protocol/openid-connect/certs`,
      end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
    });
    if (path.endsWith('/protocol/openid-connect/certs')) return responseJson(response, { keys: [jwk] });
    if (path.endsWith('/protocol/openid-connect/token')) {
      const id_token = await new SignJWT({ nonce, sid: 'test-session' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(issuer).setAudience('reference-consumer').setSubject('issuer-subject').setIssuedAt().setExpirationTime('10m').sign(privateKey);
      const access_token = await new SignJWT({ azp: 'reference-consumer', sid: 'test-session' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(issuer).setAudience('accesslobby-api').setSubject('issuer-subject').setIssuedAt().setExpirationTime('10m').sign(privateKey);
      return responseJson(response, { id_token, access_token, expires_in: 600 });
    }
    if (path === '/v1/me') return responseJson(response, { contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' } });
    if (path === '/v1/application-entry') return entry === 'allowed'
      ? responseJson(response, { contract: 'accesslobby.app-entry.v0.1', applicationId: appId, clientId: 'reference-consumer', admitted: true })
      : responseJson(response, { error: 'application_entry_denied' }, entry === 'denied' ? 403 : 503);
    if (path === '/v1/my-organizations') {
      if (pauseMembership) await pauseMembership();
      return available
        ? responseJson(response, { contract: 'accesslobby.memberships.v0.1', person: { id: personId },
          organizations: membership ? [{ id: orgId, name: '<Example team>', role: 'member' }] : [] })
        : responseJson(response, { error: 'unavailable' }, 503);
    }
    return responseJson(response, {}, 404);
  };
  upstreamOrigin = `http://127.0.0.1:${await listen(upstream)}`;
  let origin = '';
  let childStderr = '';
  const child = await listenOnClaimedPort(async port => {
    origin = `http://127.0.0.1:${port}`;
    const spawned = spawn(process.execPath, ['server.mjs'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, PORT: String(port), CONSUMER_ORIGIN: origin,
        OIDC_ISSUER: `${upstreamOrigin}/realms/accesslobby-first-party`, OIDC_CLIENT_ID: 'reference-consumer',
        ACCESSLOBBY_API_URL: upstreamOrigin, GRANTED_PERSON_IDS: personId, APP_ENTRY_REQUIRED: 'true' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    spawned.stderr.on('data', chunk => { childStderr = (childStderr + chunk).slice(-4000); });
    for (let attempt = 0; attempt < 40; attempt++) {
      try { if ((await fetch(`${origin}/health/live`)).ok) return spawned; }
      catch { if (spawned.exitCode !== null) throw new Error(`Consumer exited\n${childStderr}`); }
      await delay(50);
    }
    throw new Error(`Consumer did not start\n${childStderr}`);
  });
  try {
    const callbackForLogin = async () => {
      const login = await fetch(`${origin}/login`, { redirect: 'manual' });
      assert.equal(login.status, 303);
      const authorization = new URL(login.headers.get('location'));
      nonce = authorization.searchParams.get('nonce');
      const flowCookie = login.headers.getSetCookie()[0].split(';')[0];
      return fetch(`${origin}/callback?state=${authorization.searchParams.get('state')}&code=mock-code`, {
        headers: { cookie: flowCookie }, redirect: 'manual',
      });
    };
    assert.equal((await callbackForLogin()).status, 403);
    entry = 'unavailable';
    assert.equal((await callbackForLogin()).status, 503);
    entry = 'allowed';
    const callback = await callbackForLogin();
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), '/account-choice');
    const pendingCookie = callback.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    entry = 'denied';
    const blockedJoin = await fetch(`${origin}/join`, { method: 'POST', redirect: 'manual',
      headers: { cookie: pendingCookie, origin } });
    assert.equal(blockedJoin.status, 403);
    entry = 'allowed';
    const join = await fetch(`${origin}/join`, { method: 'POST', redirect: 'manual',
      headers: { cookie: pendingCookie, origin } });
    assert.equal(join.status, 303);
    const sessionCookie = join.headers.getSetCookie().find(value => value.startsWith('ref-session=')).split(';')[0];
    const get = path => fetch(`${origin}${path}`, { headers: { cookie: sessionCookie } });
    const choose = value => fetch(`${origin}/context`, { method: 'POST', redirect: 'manual',
      headers: { cookie: sessionCookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ organizationId: value }) });

    const home = await (await get('/')).text();
    assert.match(home, /&lt;Example team&gt;/);
    assert.doesNotMatch(home, /<Example team>/);
    assert.equal((await choose('00000000-0000-0000-0000-000000000000')).status, 403);
    assert.equal((await choose(orgId)).status, 303);
    assert.equal((await get('/private')).status, 200);
    let releaseMembership, membershipStarted;
    const started = new Promise(resolve => { membershipStarted = resolve; });
    const released = new Promise(resolve => { releaseMembership = resolve; });
    pauseMembership = async () => { membershipStarted(); await released; };
    const pendingAccess = get('/private');
    await started;
    entry = 'denied';
    pauseMembership = null;
    releaseMembership();
    const refusedAfterMembership = await pendingAccess;
    assert.equal(refusedAfterMembership.status, 403, 'Admission must be current after awaiting the selected membership');
    assert.doesNotMatch(await refusedAfterMembership.text(), /<h1>Protected resource<\/h1>/);
    assert.equal((await get('/private')).status, 403); // Local grant alone cannot admit the person.
    entry = 'unavailable';
    assert.equal((await get('/private')).status, 503);
    entry = 'allowed';
    membership = false;
    assert.equal((await get('/private')).status, 403);
    available = false;
    assert.equal((await get('/private')).status, 503);
    assert.match(await (await get('/')).text(), /For yourself/);
    assert.equal((await choose('personal')).status, 303);
    assert.equal((await get('/private')).status, 200); // Local grant remains independent.
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await new Promise(resolve => upstream.close(resolve));
  }
});
