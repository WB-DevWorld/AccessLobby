// Disposable signed OIDC/API fixture; never imported by the application.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { SignJWT, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import { BACKCHANNEL_EVENT } from '../logout.mjs';
import { listenOnClaimedPort } from './claimed-port.mjs';

const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const json = (response, body, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
export async function notesFixture(options = {}) {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...await exportJWK(publicKey), kid: 'notes-fixture', alg: 'RS256', use: 'sig' };
  const clientId = 'enben-staging-open';
  const people = { alice: '8b233ee8-1111-4444-8888-e53089a74eca', bob: '8b233ee8-2222-4444-8888-e53089a74eca' };
  const codes = new Map();
  const receipts = new Map(), privateValues = new Set(), statusByUser = new Map();
  let receiptVariant = options.receiptVariant || 'absent', statusMode = 'active', negotiations = 0, statusChecks = 0;
  let identityRequests = 0, receiptlessRequests = 0, entryChecks = 0, entryAfterCheck, entryAfterReceipt;
  let pausedEntry, pausedSessionEnd, discoveryRequests = 0, jwksRequests = 0, identityReply, tokenReply;
  const apiRequestIds = [];
  const checkAfterSeconds = options.checkAfterSeconds ?? 1, offlineGraceSeconds = options.offlineGraceSeconds ?? 2;
  let origin, upstreamOrigin, issuer, entry = 'allowed', browserUser = 'alice';
  const jwt = async (claims, audience, user, lifetime = options.tokenSeconds ?? 600) => {
    const token = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(issuer).setAudience(audience).setSubject(user).setIssuedAt().setExpirationTime(`${lifetime}s`).sign(privateKey);
    privateValues.add(token); privateValues.add(`fixture-${user}`);
    return token;
  };
  const upstream = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, upstreamOrigin);
      if (path.pathname.endsWith('/.well-known/openid-configuration')) {
        discoveryRequests++;
        if (options.callbackFailure === 'discovery' && discoveryRequests > 1) return json(response, { error: 'owned-failure' }, 503);
        return json(response, { issuer,
        authorization_endpoint: `${issuer}/protocol/openid-connect/auth`, token_endpoint: `${issuer}/protocol/openid-connect/token`,
        jwks_uri: `${issuer}/protocol/openid-connect/certs`, end_session_endpoint: `${issuer}/protocol/openid-connect/logout` });
      }
      if (path.pathname.endsWith('/certs')) { jwksRequests++; return json(response, { keys: [jwk] }); }
      if (path.pathname.endsWith('/auth')) {
        if (path.searchParams.get('client_id') !== clientId || path.searchParams.get('redirect_uri') !== `${origin}/callback` || path.searchParams.get('code_challenge_method') !== 'S256') return json(response, {}, 400);
        const user = path.searchParams.get('fixture_user') || browserUser;
        if (!people[user]) return json(response, {}, 400);
        const code = randomUUID();
        for (const value of [code, path.searchParams.get('state'), path.searchParams.get('nonce'), path.searchParams.get('code_challenge')]) privateValues.add(value);
        codes.set(code, { user, nonce: path.searchParams.get('nonce'), challenge: path.searchParams.get('code_challenge') });
        const callback = new URL(`${origin}/callback`);
        callback.searchParams.set('code', code); callback.searchParams.set('state', path.searchParams.get('state'));
        response.writeHead(303, { location: callback.href }); return response.end();
      }
      if (path.pathname.endsWith('/token')) {
        if (options.callbackFailure === 'token_exchange') return json(response, { error: 'owned-failure' }, 503);
        if (tokenReply) return json(response, { error: tokenReply.error }, tokenReply.status);
        let body = ''; for await (const chunk of request) body += chunk;
        const fields = new URLSearchParams(body), code = codes.get(fields.get('code'));
        codes.delete(fields.get('code'));
        if (!code || fields.get('client_id') !== clientId || fields.get('redirect_uri') !== `${origin}/callback` ||
            createHash('sha256').update(fields.get('code_verifier') || '').digest('base64url') !== code.challenge) return json(response, {}, 400);
        if (options.tokenRedirect) {
          response.writeHead(options.tokenRedirectStatus ?? 307, { location: options.tokenRedirect });
          return response.end();
        }
        const accessSid = options.accessSid === 'missing' ? {} : { sid: options.accessSid === 'different' ? 'fixture-other-session' : `fixture-${code.user}` };
        return json(response, { id_token: await jwt({ nonce: code.nonce, sid: `fixture-${code.user}` }, clientId, code.user, options.idSeconds),
          access_token: await jwt({ azp: clientId, ...accessSid }, 'accesslobby-api', code.user), expires_in: options.expiresIn ?? 600 });
      }
      if (path.pathname === '/health/ready') return json(response, { status: 'ready' });
      if (path.pathname === '/v1/peer-sessions/status') {
        statusChecks++;
        let body = ''; for await (const chunk of request) body += chunk;
        const receipt = receipts.get((request.headers.authorization || '').replace(/^PeerSession /, ''));
        if (request.method !== 'POST' || body || request.headers['x-accesslobby-client-id'] !== clientId || !receipt) return json(response, { error: 'invalid_peer_session' }, 401);
        const mode = statusByUser.get(receipt.user) ?? statusMode;
        if (mode === 'unavailable') return json(response, { error: 'session_service_unavailable' }, 503);
        if (mode === 'invalid') return json(response, { error: 'invalid_peer_session' }, 401);
        if (mode === 'malformed') return json(response, { contract: 'unknown', active: true });
        if (mode === 'oversized') return json(response, { padding: 'x'.repeat(4097) });
        if (mode === 'slow') { await delay(3200); if (response.destroyed) return; }
        return json(response, { contract: 'accesslobby.peer-session.v0.1', active: mode !== 'ended' && receipt.expiresAt > Date.now() / 1000,
          expiresAt: receipt.expiresAt, checkAfterSeconds });
      }
      const { payload } = await jwtVerify((request.headers.authorization || '').replace(/^Bearer /, ''), publicKey, { issuer, audience: 'accesslobby-api' });
      if (!people[payload.sub]) return json(response, {}, 401);
      if (path.pathname === '/v1/session/end' && options.sessionEndRedirect) {
        response.writeHead(307, { location: options.sessionEndRedirect });
        return response.end();
      }
      if (path.pathname === '/v1/session/end' && pausedSessionEnd) {
        const pause = pausedSessionEnd;
        pausedSessionEnd = undefined;
        pause.entered();
        await pause.untilReleased;
        return json(response, { contract: 'accesslobby.browser-session.v0.1', ended: true });
      }
      if (path.pathname === '/v1/session/end' && options.sessionEndStatus !== undefined) {
        return json(response, { contract: 'accesslobby.browser-session.v0.1', ended: true }, options.sessionEndStatus);
      }
      if (path.pathname === '/v1/me') {
        identityRequests++;
        apiRequestIds.push(request.headers['x-request-id']);
        // Exact API refusals: status/error pairs, a dropped connection or a slow reply.
        if (identityReply === 'reset') { request.socket.destroy(); return; }
        if (identityReply === 'slow') { await delay(5300); if (response.destroyed) return; }
        if (identityReply?.status) {
          response.writeHead(identityReply.status, { 'content-type': 'application/json',
            ...(identityReply.retryAfter ? { 'retry-after': String(identityReply.retryAfter) } : {}) });
          return response.end(JSON.stringify({ error: identityReply.error, requestId: 'api-fixture' }));
        }
        if (options.callbackFailure === 'identity_resolution') return json(response, { error: 'owned-failure' }, 503);
        if (options.identityRedirect) {
          response.writeHead(307, { location: options.identityRedirect });
          return response.end();
        }
        const requestedReceipt = request.headers['x-accesslobby-session-receipt'] === '1';
        if (requestedReceipt) negotiations++;
        else receiptlessRequests++;
        // Mirror the API's independent entry requirement for issuing a receipt.
        if (requestedReceipt && (receiptVariant === 'refused' || options.enforceReceiptAdmission && entry !== 'allowed')) {
          return json(response, { error: 'invalid_peer_session' }, 401);
        }
        let extra = {};
        if (receiptVariant !== 'absent') {
          const receipt = randomBytes(32).toString('base64url'); privateValues.add(receipt);
          const peerSession = { contract: 'accesslobby.peer-session.v0.1', receipt,
            expiresAt: Math.min(payload.exp, Math.floor(Date.now() / 1000) + (options.receiptSeconds ?? 600)), checkAfterSeconds, offlineGraceSeconds };
          receipts.set(receipt, { ...peerSession, user: payload.sub });
          extra = { peerSession: receiptVariant === 'null' ? null : receiptVariant === 'malformed' ? { contract: 'unknown' } : peerSession };
        }
        if (entryAfterReceipt) { entry = entryAfterReceipt; entryAfterReceipt = undefined; }
        return json(response, { contract: 'accesslobby.identity.v0.1', person: { id: people[payload.sub], status: 'active' }, ...extra });
      }
      if (path.pathname === '/v1/application-entry') {
        entryChecks++;
        const observed = entry;
        if (entryAfterCheck) { entry = entryAfterCheck; entryAfterCheck = undefined; }
        if (pausedEntry?.check === entryChecks) {
          const pause = pausedEntry;
          pausedEntry = undefined;
          pause.entered();
          await pause.untilReleased;
        }
        apiRequestIds.push(request.headers['x-request-id']);
        // Mirror the API's exact entry refusals; every other state is an ungranted/revoked/expired grant.
        const refusals = { unavailable: [503, 'identity_unavailable'], application_unavailable: [403, 'application_unavailable'],
          identity_suspended: [403, 'identity_suspended'], session_ended: [401, 'session_ended'] };
        const [status, error] = refusals[observed] ?? [403, 'application_entry_denied'];
        return observed === 'allowed'
          ? json(response, { contract: 'accesslobby.app-entry.v0.1', applicationId: '8b233ee8-3333-4444-8888-e53089a74eca', clientId, admitted: true })
          : json(response, { error }, status);
      }
      return json(response, {}, 404);
    } catch { return json(response, {}, 401); }
  });
  upstreamOrigin = `http://127.0.0.1:${await listen(upstream)}`;
  issuer = `${upstreamOrigin}/realms/accesslobby-first-party`;
  let childStderr = '', childLogs = '';
  const child = await listenOnClaimedPort(async port => {
    origin = `http://127.0.0.1:${port}`;
    const arguments_ = options.controlledClock
      ? ['--import', fileURLToPath(new URL('./controlled-clock-fixture.mjs', import.meta.url)), 'server.mjs']
      : ['server.mjs'];
    const spawned = spawn(process.execPath, arguments_, { cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, PORT: String(port), CONSUMER_ORIGIN: origin + (options.originSuffix ?? ''), OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId,
        ACCESSLOBBY_API_URL: upstreamOrigin, NOTES_ENABLED: options.notesEnabled === false ? 'false' : 'true',
        APP_ENTRY_REQUIRED: options.entryRequired === false ? 'false' : 'true', PUBLIC_REGISTRATION_ENABLED: 'false', GRANTED_PERSON_IDS: '',
        ...(options.discoveryCacheSeconds !== undefined ? { OIDC_DISCOVERY_CACHE_SECONDS: String(options.discoveryCacheSeconds) } : {}),
        ...(options.appsUrl ? { ACCESSLOBBY_APPS_URL: options.appsUrl } : {}) },
      stdio: ['ignore', 'pipe', 'pipe', ...(options.controlledClock ? ['ipc'] : [])] });
    spawned.stderr.on('data', chunk => { childStderr = (childStderr + chunk).slice(-4000); });
    spawned.stdout.on('data', chunk => { childLogs += chunk; });
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try { ready = (await fetch(`${origin}/health/live`)).ok; if (ready) break; } catch { /* startup */ }
      if (spawned.exitCode !== null) throw new Error(`Notes fixture app exited\n${childStderr}`);
      await delay(50);
    }
    if (!ready) throw new Error(`Notes fixture app did not start\n${childStderr}`);
    return spawned;
  });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    await new Promise(resolve => upstream.close(resolve));
  };
  try {
    assert.equal(origin.startsWith('http://127.0.0.1:'), true);
  } catch (error) { await close(); throw error; }
  return { origin, issuer, clientId, close,
    async advanceClock(milliseconds) {
      assert.equal(options.controlledClock, true);
      const requestId = randomUUID();
      const advanced = once(child, 'message');
      child.send({ kind: 'owned-clock-advance', milliseconds, requestId });
      assert.deepEqual((await advanced)[0], { kind: 'owned-clock-advanced', requestId });
    },
    get negotiations() { return negotiations; }, get statusChecks() { return statusChecks; },
    get identityRequests() { return identityRequests; }, get receiptlessRequests() { return receiptlessRequests; },
    get entryChecks() { return entryChecks; },
    get failureRecords() { return childStderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); },
    async waitForFailureRecords(count) {
      for (let attempt = 0; attempt < 50 && this.failureRecords.length < count; attempt++) await delay(10);
      assert.equal(this.failureRecords.length, count);
      return this.failureRecords;
    },
    get discoveryRequests() { return discoveryRequests; }, get jwksRequests() { return jwksRequests; },
    get apiRequestIds() { return [...apiRequestIds]; },
    setIdentityReply: value => { identityReply = value; }, setTokenReply: value => { tokenReply = value; },
    setReceiptVariant: value => { receiptVariant = value; },
    setStatus(value, user) { if (user) statusByUser.set(user, value); else statusMode = value; },
    assertPrivate(...outputs) {
      const combined = [childStderr, childLogs, ...outputs].join('\n');
      for (const value of privateValues) assert.ok(!combined.includes(value), 'Tokens, provider sessions and receipt capabilities must stay private');
    },
    setEntry: value => { entry = value; }, setBrowserUser: user => { browserUser = user; },
    setEntryAfterCheck: value => { entryAfterCheck = value; },
    setEntryAfterReceipt: value => { entryAfterReceipt = value; },
    pauseEntryCheck(check) {
      let entered, release;
      const whenEntered = new Promise(resolve => { entered = resolve; });
      const untilReleased = new Promise(resolve => { release = resolve; });
      pausedEntry = { check, entered, untilReleased };
      return { whenEntered, release };
    },
    pauseSessionEnd() {
      let entered, release;
      const whenEntered = new Promise(resolve => { entered = resolve; });
      const untilReleased = new Promise(resolve => { release = resolve; });
      pausedSessionEnd = { entered, untilReleased };
      return { whenEntered, release };
    },
    logoutToken: user => jwt({ sid: `fixture-${user}`, jti: randomUUID(), events: { [BACKCHANNEL_EVENT]: {} } }, clientId, user),
    async beginCallback(user) {
      const start = await fetch(`${origin}/login`, { redirect: 'manual' });
      const authorization = new URL(start.headers.get('location')); authorization.searchParams.set('fixture_user', user);
      const authorized = await fetch(authorization, { redirect: 'manual' });
      return { url: authorized.headers.get('location'), cookie: start.headers.getSetCookie()[0].split(';')[0] };
    },
    async callback(user) {
      const pending = await this.beginCallback(user);
      return fetch(pending.url, { redirect: 'manual', headers: { cookie: pending.cookie } });
    },
    async login(user) {
      const callback = await this.callback(user);
      assert.equal(callback.status, 303);
      if (callback.headers.get('location') === '/account-choice') {
        const pending = callback.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
        const joined = await fetch(`${origin}/join`, { method: 'POST', redirect: 'manual', headers: { origin, cookie: pending } });
        assert.equal(joined.status, 303);
        return joined.headers.getSetCookie().find(value => value.startsWith('ref-session=')).split(';')[0];
      }
      return callback.headers.getSetCookie().find(value => value.startsWith('ref-session=')).split(';')[0];
    },
  };
}
