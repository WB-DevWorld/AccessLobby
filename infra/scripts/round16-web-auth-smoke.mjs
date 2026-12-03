#!/usr/bin/env node
/** Real production Next callbacks and native mutation requests with an owned
 * loopback signed issuer/API. No native IAM, host or human acceptance. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(new URL('../..', import.meta.url).pathname);
const web = resolve(root, 'apps/web'), standalone = resolve(web, '.next/standalone/apps/web');
const requireWeb = createRequire(resolve(web, 'package.json'));
const { SignJWT, exportJWK, generateKeyPair, jwtVerify } = await import(pathToFileURL(requireWeb.resolve('jose')).href);
const report = { contract: 'accesslobby.round16-web-auth.v1', productionNextRuntime: true,
  signedLoopbackOidc: true, syntheticApi: true, nativeIamQualified: false,
  hostQualified: false, liveChanges: false, startedAt: new Date().toISOString(), checks: [], passed: false };
const servers = [], codes = new Map(), people = new Map(), children = [];
let origin, issuer, apiOrigin, foreignOrigin, nextRole = 'ordinary', exchanges = 0, discoveries = 0;
let foreignBodies = [], redirectMutation = false, oldStarted, releaseOld, heldOld;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function listen(server) {
  servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
  response.end(JSON.stringify(value));
}
async function body(request) {
  let value = ''; for await (const chunk of request) { value += chunk; assert(Buffer.byteLength(value) <= 16384); } return value;
}
const cookieHeader = jar => [...jar].map(([name, value]) => name + '=' + value).join('; ');
function applyCookies(jar, response) {
  for (const header of response.headers.getSetCookie()) {
    for (const cookie of header.split(/,\s*(?=[^;,]+=)/)) {
      const part = cookie.split(';')[0], index = part.indexOf('=');
      if (index < 0) continue;
      const name = part.slice(0, index), value = part.slice(index + 1);
      if (/;\s*Max-Age=0(?:;|$)/i.test(cookie)) jar.delete(name); else jar.set(name, value);
    }
  }
}
async function check(name, work) {
  try { await work(); report.checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) {
    report.checks.push({ name, result: 'FAIL', failureKind: error?.name ?? 'Error' });
    console.error('FAIL ' + name + ' (' + (error?.name ?? 'Error') + ')');
  }
}
const request = (path, jar, init = {}) => fetch(origin + path, { ...init, redirect: 'manual',
  headers: { ...init.headers, cookie: cookieHeader(jar) }, signal: AbortSignal.timeout(15000) });
async function begin(jar, role) {
  const login = await request('/auth/login?intent=switch', jar);
  assert.equal(login.status, 307); applyCookies(jar, login);
  nextRole = role;
  const authorization = await fetch(login.headers.get('location'), { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  assert.equal(authorization.status, 302);
  return new URL(authorization.headers.get('location'));
}
async function complete(jar, callback) {
  const response = await request(callback.pathname + callback.search, jar);
  assert.equal(response.status, 307); assert.equal(new URL(response.headers.get('location')).pathname, '/contexts');
  applyCookies(jar, response); assert(jar.get('al-session'));
  return response;
}
try {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: randomUUID(), alg: 'RS256', use: 'sig' };
  issuer = await listen(createServer(async (req, res) => {
    try {
      const path = new URL(req.url, issuer);
      if (path.pathname.endsWith('/.well-known/openid-configuration')) {
        discoveries++; return json(res, 200, { issuer, authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks', end_session_endpoint: issuer + '/logout' });
      }
      if (path.pathname.endsWith('/jwks')) return json(res, 200, { keys: [jwk] });
      if (path.pathname.endsWith('/authorize')) {
        assert.equal(path.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(path.searchParams.get('redirect_uri'), origin + '/auth/callback');
        const code = randomBytes(32).toString('base64url'), subject = 'owned-' + randomUUID(), person = randomUUID();
        const entry = { nonce: path.searchParams.get('nonce'), challenge: path.searchParams.get('code_challenge'),
          subject, person, role: nextRole, org: randomUUID() };
        people.set(subject, entry); codes.set(code, entry);
        const callback = new URL(origin + '/auth/callback'); callback.searchParams.set('code', code);
        callback.searchParams.set('state', path.searchParams.get('state'));
        res.writeHead(302, { location: callback.href, 'cache-control': 'private, no-store' }); res.end(); return;
      }
      if (path.pathname.endsWith('/token')) {
        const fields = new URLSearchParams(await body(req)), entry = codes.get(fields.get('code')); assert(entry);
        assert.equal(req.method, 'POST'); assert.equal(fields.get('client_id'), 'accesslobby-web');
        assert.equal(fields.get('redirect_uri'), origin + '/auth/callback');
        assert.equal(createHash('sha256').update(fields.get('code_verifier')).digest('base64url'), entry.challenge);
        codes.delete(fields.get('code')); exchanges++;
        const now = Math.floor(Date.now() / 1000), sid = 'owned-' + randomUUID();
        const sign = (value, audience) => new SignJWT(value).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
          .setIssuer(issuer).setSubject(entry.subject).setAudience(audience).setIssuedAt(now).setExpirationTime(now + 300).sign(privateKey);
        return json(res, 200, { id_token: await sign({ nonce: entry.nonce, sid }, 'accesslobby-web'),
          access_token: await sign({ azp: 'accesslobby-web', sid }, 'accesslobby-api'), expires_in: 300 });
      }
      json(res, 404, {});
    } catch { json(res, 400, { error: 'owned_issuer_refused' }); }
  })) + '/realms/round16';
  foreignOrigin = await listen(createServer(async (req, res) => {
    foreignBodies.push(await body(req));
    json(res, 200, { id: randomUUID(), name: 'Owned redirect probe', role: 'owner' });
  }));
  apiOrigin = await listen(createServer(async (req, res) => {
    try {
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      const { payload } = await jwtVerify(token, publicKey, { issuer, audience: 'accesslobby-api', algorithms: ['RS256'] });
      assert.equal(payload.azp, 'accesslobby-web'); const entry = people.get(payload.sub); assert(entry);
      if (req.url === '/v1/me') {
        if (entry.role === 'held-old') {
          oldStarted.resolve(); await releaseOld.promise;
          return json(res, 403, { error: 'identity_suspended' });
        }
        return json(res, 200, { contract: 'accesslobby.identity.v0.1', person: { id: entry.person, status: 'active' } });
      }
      if (req.url === '/v1/contexts') return json(res, 200, { person: { id: entry.person },
        contexts: [{ type: 'personal' }, { type: 'organization', id: entry.org, name: 'Owned group', role: 'member' }], invitations: [] });
      if (req.url === '/v1/organizations' && req.method === 'POST' && redirectMutation) {
        res.writeHead(307, { location: foreignOrigin + '/redirected-private-mutation' }); res.end(); return;
      }
      if (req.url === '/v1/admin/access') return json(res, 403, { error: 'operator_access_denied' });
      if (req.url === '/v1/applications/visible') return json(res, 200, { contract: 'accesslobby.applications.v0.1', applications: [] });
      json(res, 404, {});
    } catch { json(res, 401, { error: 'owned_api_refused' }); }
  }));
  const reserved = createServer(); origin = await listen(reserved); await new Promise(done => reserved.close(done));
  cpSync(resolve(web, 'public'), resolve(standalone, 'public'), { recursive: true });
  cpSync(resolve(web, '.next/static'), resolve(standalone, '.next/static'), { recursive: true });
  const child = spawn(process.execPath, [resolve(standalone, 'server.js')], { cwd: root, env: { ...process.env,
    WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web',
    SESSION_SECRET: randomBytes(32).toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false',
    NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: new URL(origin).port }, stdio: ['ignore', 'ignore', 'ignore'] });
  children.push(child); child.on('error', () => {});
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null || child.signalCode) break;
    try { ready = (await fetch(origin + '/manifest.webmanifest', { signal: AbortSignal.timeout(1000) })).ok; } catch {}
    if (ready) break; await new Promise(done => setTimeout(done, 100));
  }
  assert(ready, 'owned_production_web_not_ready');
  await check('HEAD callbacks cannot exchange a valid code or write cookies', async () => {
    const jar = new Map(), callback = await begin(jar, 'head');
    const before = { exchanges, discoveries }, flow = jar.get('al-flow');
    const response = await request(callback.pathname + callback.search, jar, { method: 'HEAD' });
    assert.equal(response.status, 204); assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(exchanges, before.exchanges); assert.equal(discoveries, before.discoveries);
    applyCookies(jar, response); assert.equal(jar.get('al-flow'), flow);
    await complete(jar, callback);
  });
  await check('speculative callback GETs leave a one-time code and current cookies for deliberate navigation', async () => {
    const jar = new Map(); await complete(jar, await begin(jar, 'background-existing'));
    const callback = await begin(jar, 'background-next'), before = new Map(jar);
    const counts = { exchanges, discoveries };
    for (const headers of [{ purpose: 'prefetch' }, { rsc: '1' }, { 'next-router-prefetch': '1' },
      { 'sec-purpose': 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }]) {
      let response = await request(callback.pathname + callback.search, jar, { headers });
      let frameworkRscRedirectFollowed = false;
      if (headers.rsc === '1' && response.status === 307 && response.headers.has('location')) {
        const location = new URL(response.headers.get('location'), origin);
        // Current Next adds the RSC cache-busting query before dispatching the
        // route. Follow only that exact owned callback, never the login result.
        if (location.origin === origin && location.pathname === callback.pathname && location.searchParams.has('_rsc') &&
            ['state', 'code'].every(name => location.searchParams.get(name) === callback.searchParams.get(name))) {
          assert.equal(response.headers.get('set-cookie'), null);
          assert.equal(exchanges, counts.exchanges); assert.equal(discoveries, counts.discoveries);
          response = await request(location.pathname + location.search, jar, { headers });
          frameworkRscRedirectFollowed = true;
        }
      }
      (report.backgroundCallbackProbes ??= []).push({ requestHeaderNames: Object.keys(headers),
        status: response.status, issuerDiscoveryDelta: discoveries - counts.discoveries,
        codeExchangeDelta: exchanges - counts.exchanges, wroteCookies: response.headers.has('set-cookie'),
        codeStillPending: codes.has(callback.searchParams.get('code')),
        frameworkRscRedirectFollowed,
        redirectPathname: response.headers.has('location') ? new URL(response.headers.get('location'), origin).pathname : null });
      assert.equal(response.status, 204); assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('location'), null); assert.equal(await response.text(), '');
      assert.match(response.headers.get('cache-control') || '', /private, no-store/);
      applyCookies(jar, response); assert.deepEqual(jar, before);
      assert.equal(exchanges, counts.exchanges); assert.equal(discoveries, counts.discoveries);
      assert(codes.has(callback.searchParams.get('code')), 'A background GET must not consume its one-time code');
    }
    await complete(jar, callback);
    assert.equal(exchanges, counts.exchanges + 1);
    assert.notEqual(jar.get('al-session'), before.get('al-session'));
    assert.equal(codes.has(callback.searchParams.get('code')), false);
  });
  await check('ambiguous callback parameters preserve the pending code and current browser state', async () => {
    const jar = new Map(); await complete(jar, await begin(jar, 'ambiguous-existing'));
    for (const [field, value] of [['state', 'different-state'], ['state', null], ['code', 'different-code'], ['code', null]]) {
      const callback = await begin(jar, 'ambiguous-next'), before = new Map(jar);
      const counts = { exchanges, discoveries }, ambiguous = new URL(callback);
      ambiguous.searchParams.append(field, value ?? callback.searchParams.get(field));
      const response = await request(ambiguous.pathname + ambiguous.search, jar);
      assert.equal(response.status, 307);
      assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'login_failed');
      assert.equal(response.headers.get('set-cookie'), null);
      applyCookies(jar, response); assert.deepEqual(jar, before);
      assert.equal(exchanges, counts.exchanges); assert.equal(discoveries, counts.discoveries);
      assert(codes.has(callback.searchParams.get('code')), 'Ambiguous parameters must not consume a valid one-time code');
      await complete(jar, callback);
      assert.equal(exchanges, counts.exchanges + 1);
    }
  });
  await check('a delayed restricted callback cannot delete a newer session, context or pending flow', async () => {
    const jar = new Map(); oldStarted = deferred(); releaseOld = deferred();
    const old = await begin(jar, 'held-old');
    heldOld = request(old.pathname + old.search, jar);
    let waitTimer;
    try {
      await Promise.race([oldStarted.promise, new Promise((_, reject) => {
        waitTimer = setTimeout(() => reject(new Error('held_request_not_observed')), 10000);
      })]);
    } finally { clearTimeout(waitTimer); }
    await complete(jar, await begin(jar, 'fresh'));
    const freshPerson = [...people.values()].find(entry => entry.role === 'fresh');
    const selected = await request('/contexts/action', jar, { method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ intent: 'select', organizationId: freshPerson.org }) });
    assert.equal(selected.status, 303); applyCookies(jar, selected); assert(jar.get('al-context'));
    const session = jar.get('al-session'), context = jar.get('al-context');
    await begin(jar, 'pending-new'); const flow = jar.get('al-flow');
    releaseOld.resolve(); const response = await heldOld;
    assert.equal(response.status, 307); assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'account_restricted');
    assert.equal(response.headers.get('set-cookie'), null);
    applyCookies(jar, response); assert.equal(jar.get('al-session'), session); assert.equal(jar.get('al-flow'), flow);
    assert.equal(jar.get('al-context'), context);
    assert.equal((await request('/account', jar)).status, 200);
  });
  await check('an invalid older callback leaves the current session and fresh challenge untouched', async () => {
    const jar = new Map(); await complete(jar, await begin(jar, 'fresh-invalid-control'));
    await begin(jar, 'pending-invalid-control'); const before = new Map(jar);
    const response = await request('/auth/callback?state=unrelated&code=unrelated', jar);
    assert.equal(response.status, 307); assert.equal(response.headers.get('set-cookie'), null);
    applyCookies(jar, response); assert.deepEqual(jar, before);
  });
  await check('a native private mutation cannot forward its body to a redirected origin', async () => {
    const jar = new Map(); await complete(jar, await begin(jar, 'mutation-control'));
    redirectMutation = true; foreignBodies = [];
    const response = await request('/contexts/action', jar, { method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'intent=create&name=Owned+redirect+probe' });
    assert.equal(response.status, 303); assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'action_unconfirmed');
    assert.deepEqual(foreignBodies, []);
  });
  report.passed = report.checks.every(entry => entry.result === 'PASS');
} catch (error) {
  report.setupFailureKind = error?.name ?? 'Error'; console.error('FAIL owned fixture setup (' + report.setupFailureKind + ')');
} finally {
  releaseOld?.resolve();
  await heldOld?.catch(() => {});
  for (const child of children) if (child.exitCode === null && !child.signalCode) { child.kill('SIGTERM'); await once(child, 'exit'); }
  for (const server of servers) if (server.listening) {
    server.closeAllConnections(); await new Promise(done => server.close(done));
  }
  report.finishedAt = new Date().toISOString();
  const directory = resolve(process.env.ROUND16_WEB_AUTH_OUTPUT ?? resolve(root, 'artifacts/round16-web-auth'));
  mkdirSync(directory, { recursive: true }); writeFileSync(resolve(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Round16 web auth: ' + report.checks.filter(entry => entry.result === 'PASS').length + '/' + report.checks.length + ' pass');
  if (!report.passed) process.exitCode = 1;
}
