import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, randomUUID, scryptSync } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { listenOnClaimedPort } from './claimed-port.mjs';

async function fixture() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'oidc-protocol-fixture', alg: 'RS256', use: 'sig' };
  const client = 'reference-protocol-fixture', codes = new Map(), privateValues = new Set();
  let issuer, upstreamOrigin, origin, change = () => {}, identityRequests = 0, exchanges = 0, logs = '';
  const sign = async claims => {
    const value = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).sign(privateKey);
    privateValues.add(value); return value;
  };
  const upstream = createServer(async (request, response) => {
    const json = (body, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    try {
      const url = new URL(request.url, upstreamOrigin);
      if (url.pathname.endsWith('/.well-known/openid-configuration')) return json({ issuer,
        authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/logout` });
      if (url.pathname.endsWith('/jwks')) return json({ keys: [jwk] });
      if (url.pathname.endsWith('/auth')) {
        assert.equal(url.searchParams.get('client_id'), client);
        assert.equal(url.searchParams.get('redirect_uri'), `${origin}/callback`);
        assert.equal(url.searchParams.get('response_type'), 'code');
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        assert.ok(url.searchParams.get('nonce')); assert.ok(url.searchParams.get('state'));
        const code = randomUUID(); privateValues.add(code);
        codes.set(code, { challenge: url.searchParams.get('code_challenge'), nonce: url.searchParams.get('nonce') });
        const callback = new URL(`${origin}/callback`);
        callback.searchParams.set('code', code); callback.searchParams.set('state', url.searchParams.get('state'));
        response.writeHead(303, { location: callback.href }); return response.end();
      }
      if (url.pathname.endsWith('/token')) {
        let body = ''; for await (const chunk of request) body += chunk;
        const fields = new URLSearchParams(body), flow = codes.get(fields.get('code'));
        codes.delete(fields.get('code'));
        assert.ok(flow); assert.equal(fields.get('grant_type'), 'authorization_code');
        assert.equal(fields.get('client_id'), client); assert.equal(fields.get('redirect_uri'), `${origin}/callback`);
        assert.equal(createHash('sha256').update(fields.get('code_verifier')).digest('base64url'), flow.challenge);
        exchanges++;
        const now = Math.floor(Date.now() / 1000);
        const id = { iss: issuer, aud: client, sub: 'owned-human', nonce: flow.nonce, iat: now, exp: now + 300, sid: 'owned-browser' };
        const access = { iss: issuer, aud: 'accesslobby-api', sub: id.sub, azp: client, iat: now, exp: now + 300, sid: id.sid };
        change(id, access);
        return json({ id_token: await sign(id), access_token: await sign(access), expires_in: 300 });
      }
      if (url.pathname === '/v1/me') {
        identityRequests++;
        return json({ contract: 'accesslobby.identity.v0.1', person: { id: 'd387af79-a1bf-43bd-8e05-1c7348921fdb', status: 'active' } });
      }
      json({}, 404);
    } catch { json({}, 400); }
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  upstreamOrigin = `http://127.0.0.1:${upstream.address().port}`; issuer = `${upstreamOrigin}/realms/owned`;
  let child;
  try {
    child = await listenOnClaimedPort(async port => {
      origin = `http://127.0.0.1:${port}`;
      const process = spawn(globalThis.process.execPath, ['server.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: { ...globalThis.process.env, PORT: String(port), CONSUMER_ORIGIN: origin, OIDC_ISSUER: issuer,
          OIDC_CLIENT_ID: client, ACCESSLOBBY_API_URL: upstreamOrigin, NOTES_ENABLED: 'false', APP_ENTRY_REQUIRED: 'false',
          PUBLIC_REGISTRATION_ENABLED: 'false', GRANTED_PERSON_IDS: '', LEGACY_TEST_USERNAME: 'owned-legacy',
          LEGACY_TEST_PASSWORD_SCRYPT: `owned-salt:${scryptSync('owned-password', 'owned-salt', 32).toString('base64url')}` }, stdio: ['ignore', 'pipe', 'pipe'] });
      process.stdout.on('data', chunk => { logs += chunk; }); process.stderr.on('data', chunk => { logs += chunk; });
      for (let attempt = 0; attempt < 60; attempt++) {
        try { if ((await fetch(`${origin}/health/live`)).status === 200) return process; } catch { /* bounded startup */ }
        if (process.exitCode !== null) throw new Error('Owned reference fixture exited');
        await delay(25);
      }
      process.kill(); throw new Error('Owned reference fixture did not start');
    });
  } catch (error) { await new Promise(resolve => upstream.close(resolve)); throw error; }
  return {
    set(value = () => {}) { change = value; },
    get identityRequests() { return identityRequests; }, get exchanges() { return exchanges; },
    async legacyLogin() {
      const result = await fetch(`${origin}/legacy-login`, { method: 'POST', redirect: 'manual',
        headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'owned-legacy', password: 'owned-password' }) });
      assert.equal(result.status, 303);
      return result.headers.getSetCookie()[0].split(';')[0];
    },
    async beginLink(legacyCookie) {
      const start = await fetch(`${origin}/connect`, { method: 'POST', redirect: 'manual', headers: { origin, cookie: legacyCookie } });
      assert.equal(start.status, 303);
      const authorization = new URL(start.headers.get('location'));
      const authorized = await fetch(authorization, { redirect: 'manual' });
      assert.equal(authorized.status, 303);
      const flowCookie = start.headers.getSetCookie()[0].split(';')[0];
      return { authorization, complete: (cookie = legacyCookie) => fetch(authorized.headers.get('location'),
        { redirect: 'manual', headers: { cookie: `${flowCookie}; ${cookie}` } }) };
    },
    async callback(stateChange) {
      const start = await fetch(`${origin}/login`, { redirect: 'manual' });
      assert.equal(start.status, 303);
      const flowCookie = start.headers.getSetCookie()[0].split(';')[0];
      const authorization = await fetch(start.headers.get('location'), { redirect: 'manual' });
      assert.equal(authorization.status, 303);
      const callback = new URL(authorization.headers.get('location'));
      if (typeof stateChange === 'function') stateChange(callback);
      else if (stateChange) callback.searchParams.set('state', stateChange);
      return fetch(callback, { redirect: 'manual', headers: { cookie: flowCookie } });
    },
    async close() {
      if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
      await new Promise(resolve => upstream.close(resolve));
      for (const value of privateValues) assert.equal(logs.includes(value), false, 'Callback credentials must not enter logs');
    },
  };
}

test('reference genuine Code+PKCE callback validates ID-token audience and required claims before identity resolution', async t => {
  const f = await fixture();
  try {
    await t.test('current own-client string and singleton-array ID audiences succeed', async () => {
      for (const aud of [undefined, ['reference-protocol-fixture']]) {
        f.set(id => { if (aud) id.aud = aud; id.azp = 'reference-protocol-fixture'; });
        const result = await f.callback(); assert.equal(result.status, 303);
        assert.equal(result.headers.get('location'), '/account-choice');
        assert.ok(result.headers.getSetCookie().some(cookie => cookie.startsWith('ref-pending=')));
      }
    });
    await t.test('untrusted extra audience and foreign ID authorized party never reach identity API or create auth', async () => {
      for (const change of [id => { id.aud = ['reference-protocol-fixture', 'untrusted-peer']; id.azp = 'reference-protocol-fixture'; },
        id => { id.azp = 'untrusted-peer'; }]) {
        f.set(change); const before = f.identityRequests;
        const result = await f.callback(); assert.equal(result.status, 502); assert.equal(result.headers.get('set-cookie'), null);
        assert.equal(f.identityRequests, before);
      }
    });
    await t.test('required issued-at and subject types reject alongside existing signed expiry and nonce protections', async () => {
      for (const change of [id => { delete id.iat; }, id => { id.sub = 23; }, id => { delete id.exp; },
        id => { id.exp = Math.floor(Date.now() / 1000) - 10; }, id => { id.nonce = 'another-flow'; }]) {
        f.set(change); const before = f.identityRequests;
        const result = await f.callback(); assert.equal(result.status, 502); assert.equal(result.headers.get('set-cookie'), null);
        assert.equal(f.identityRequests, before);
      }
    });
    await t.test('mismatched state never exchanges the code', async () => {
      f.set(); const before = f.exchanges;
      const result = await f.callback('another-flow'); assert.equal(result.status, 400);
      assert.equal(f.exchanges, before);
    });
    await t.test('ambiguous repeated state or code never exchanges or establishes a local account', async () => {
      for (const name of ['state', 'code']) {
        for (const repeatOriginal of [true, false]) {
          f.set(); const before = { exchanges: f.exchanges, identityRequests: f.identityRequests };
          const result = await f.callback(callback => callback.searchParams.append(name,
            repeatOriginal ? callback.searchParams.get(name) : 'another-value'));
          assert.equal(result.status, 400, `Repeated ${name} must be rejected even when values agree`);
          assert.equal(result.headers.get('set-cookie'), null);
          assert.equal(result.headers.get('location'), null);
          assert.equal(f.exchanges, before.exchanges);
          assert.equal(f.identityRequests, before.identityRequests);
        }
      }
    });
  } finally { await f.close(); }
});


test('reference explicit linking requires signed fresh authentication and the captured existing-app session', async t => {
  const f = await fixture();
  try {
    await t.test('linking requests mandatory fresh authentication', async () => {
      const flow = await f.beginLink(await f.legacyLogin());
      assert.equal(flow.authorization.searchParams.get('prompt'), 'login');
      assert.equal(flow.authorization.searchParams.get('max_age'), '0');
    });
    await t.test('missing, stale, future or noninteger auth_time never links the account', async () => {
      for (const mutate of [id => { delete id.auth_time; }, id => { id.auth_time = Math.floor(Date.now() / 1000) - 60; },
        id => { id.auth_time = Math.floor(Date.now() / 1000) + 60; }, id => { id.auth_time = 'now'; }]) {
        f.set(mutate);
        const flow = await f.beginLink(await f.legacyLogin());
        const result = await flow.complete();
        assert.equal(result.status, 502);
        assert.equal(result.headers.get('set-cookie'), null);
      }
      f.set();
      assert.equal((await f.callback()).headers.get('location'), '/account-choice', 'Refused fresh-proof attempts must leave the local link absent');
    });
    await t.test('another existing-app session cannot complete the captured linking flow', async () => {
      f.set(id => { id.auth_time = Math.floor(Date.now() / 1000); });
      const flow = await f.beginLink(await f.legacyLogin());
      const newer = await f.legacyLogin();
      const result = await flow.complete(newer);
      assert.equal(result.status, 401);
      assert.equal(result.headers.get('set-cookie'), null);
      f.set();
      assert.equal((await f.callback()).headers.get('location'), '/account-choice');
    });
    await t.test('current signed authentication and unchanged captured local session establish the link', async () => {
      f.set(id => { id.auth_time = Math.floor(Date.now() / 1000); });
      const flow = await f.beginLink(await f.legacyLogin());
      const result = await flow.complete();
      assert.equal(result.status, 303);
      assert.equal(result.headers.get('location'), '/');
      assert.ok(result.headers.getSetCookie().some(cookie => cookie.startsWith('ref-session=')));
      f.set();
      assert.equal((await f.callback()).headers.get('location'), '/', 'Later normal login reuses the explicit local link without fresh linking');
    });
  } finally { await f.close(); }
});

test('reference signed issue times reject unsupported future authority while retaining five-second skew and absent access iat', async () => {
  const f = await fixture();
  try {
    for (const mutate of [id => { id.iat = Math.floor(Date.now() / 1000) + 60; },
      (id, access) => { access.iat = Math.floor(Date.now() / 1000) + 60; },
      (id, access) => { access.iat = 'future'; }]) {
      f.set(mutate); const before = f.identityRequests;
      const result = await f.callback();
      assert.equal(result.status, 502);
      assert.equal(result.headers.get('set-cookie'), null);
      assert.equal(f.identityRequests, before);
    }
    for (const mutate of [id => { id.iat = Math.floor(Date.now() / 1000) + 5; },
      (id, access) => { access.iat = Math.floor(Date.now() / 1000) + 5; },
      (id, access) => { delete access.iat; }]) {
      f.set(mutate);
      const result = await f.callback();
      assert.equal(result.status, 303);
      assert.equal(result.headers.get('location'), '/account-choice');
    }
  } finally { await f.close(); }
});
