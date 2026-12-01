/** Genuine local Code+PKCE acceptance for both production receipt clients.
 * Own schema, issuer, API, proxy, production Next and reference app. Proxy
 * mutations are explicitly older-API/malformed/outage faults; normal callbacks
 * and receipt status always use the actual PostgreSQL API. Never a live signer. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const requireApi = createRequire(resolve(root, 'apps/api/package.json'));
const { Pool } = requireApi('pg');
const { SignJWT, generateKeyPair, exportJWK, jwtDecrypt } = await import(pathToFileURL(requireApi.resolve('jose')).href);
const { migrationFiles } = await import(pathToFileURL(resolve(root, 'apps/api/dist/migration-files.js')).href);
const { ApplicationStore } = await import(pathToFileURL(resolve(root, 'apps/api/dist/applications.js')).href);
const hash = value => createHash('sha256').update(value).digest('hex');

async function port() {
  const listener = createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const result = listener.address().port; await new Promise(resolve => listener.close(resolve)); return result;
}
async function close(server) {
  if (!server?.listening) return;
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
async function ready(url, child) {
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null || child.signalCode) throw new Error('Round-five receipt runtime exited before readiness');
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Round-five receipt runtime readiness timed out');
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const stopped = once(child, 'exit').catch(() => {}); child.kill('SIGTERM'); let timer;
  await Promise.race([stopped, new Promise(resolve => { timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); })]); clearTimeout(timer);
}

export async function runProductionReceiptFailure({ browser, check, noPrivateValues }) {
  assert(process.env.TEST_DATABASE_URL, 'Receipt smoke requires isolated PostgreSQL');
  const database = new URL(process.env.TEST_DATABASE_URL);
  assert(['127.0.0.1', 'localhost'].includes(database.hostname), 'Receipt PostgreSQL must be local');
  const schema = 'alr5receipt_' + randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: database.href, max: 1 });
  database.searchParams.set('options', '-c search_path=' + schema);
  const pool = new Pool({ connectionString: database.href, max: 5 });
  const servers = [], children = [], contexts = [], secrets = new Set();
  const signingKey = randomBytes(32), codes = new Map(), iamSessions = new Map(), tokenBehaviors = new Map(), receipts = new Map();
  let createdSchema = false, runtimeErrors = 0, issuer, apiOrigin, proxyOrigin, webOrigin, referenceOrigin;
  let phase = 'setup', lastDocumentStatus;
  const behavior = { status: 'normal', newIdentity: 'normal', token: 'normal' };
  const tokenActors = new Map(), receiptRecords = new Map(), statusModes = new Map();
  const observations = [], outageTiming = {};
  let timers = [];
  const waitUntil = async deadline => { while (Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, Math.min(1000, deadline - Date.now()))); };
  const counts = { pkce: 0, negotiatedWeb: 0, negotiatedReference: 0, status: 0 };
  const authorizationChecks = [], tokenChecks = [];
  const owner = { id: randomUUID(), subject: 'private-round5-code-subject-' + randomUUID() };
  const actors = Object.fromEntries(['webA', 'webB', 'reference', 'referenceControl', 'timeoutWeb', 'timeoutReference',
    'shortWeb', 'shortReference', 'failedWeb', 'failedReference', 'shared'].map(name => [name, {
    ...owner, role: name, sid: 'private-production-code-sid-' + randomUUID(), ttl: name.startsWith('short') ? 8 : 300, fault: 'normal',
  }]));
  for (const actor of Object.values(actors)) { secrets.add(actor.subject); secrets.add(actor.sid); }
  function privateAbsent(value) {
    noPrivateValues(value); const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private genuine receipt fixture value reached output');
  }
  function receiptEnvelope(payload) {
    assert(!Object.hasOwn(payload, 'accessToken') && !Object.hasOwn(payload, 'peerSession') && !Object.hasOwn(payload, 'receiptCheckedAt'),
      'A negotiated cookie must not expose the rollback reader\'s legacy token field');
    const envelope = payload.receiptSession;
    assert(envelope && envelope.contract === 'accesslobby.web-receipt-session.v0.1');
    assert(typeof envelope.accessToken === 'string' && envelope.accessToken.length > 0);
    assert(envelope.peerSession && typeof envelope.peerSession.receipt === 'string');
    // The qualified rollback reader accepts only a nonempty top-level token.
    assert.equal(typeof payload.accessToken === 'string' && payload.accessToken.length > 0, false);
    return envelope;
  }
  function start(args, cwd, env) {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    // Runtime logs are deliberately discarded: callback codes and bearer
    // capabilities never belong to retained smoke output, including failures.
    child.stdout.resume(); child.stderr.resume(); child.on('error', () => {}); children.push(child); return child;
  }
  async function listen(server) {
    servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening'); return 'http://127.0.0.1:' + server.address().port;
  }
  async function body(request, max = 16384) {
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; assert(size <= max, 'Owned fixture body exceeded limit'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  }
  function jsonResponse(response, status, value) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value));
  }
  let privateKey, jwk;
  async function mint(actor, client, audience = 'accesslobby-api', extra = {}) {
    const token = await new SignJWT({ azp: client, sid: actor.sid, ...extra }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(issuer).setSubject(actor.subject).setAudience(audience).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + actor.ttl).sign(privateKey);
    secrets.add(token); tokenActors.set(token, actor); return token;
  }
  async function browserFor(actor) {
    const context = await browser.newContext({ serviceWorkers: 'allow' }); contexts.push(context);
    const iam = randomBytes(24).toString('base64url'); iamSessions.set(iam, actor); secrets.add(iam);
    // Match the owned issuer logout's exact cookie path; addCookies(url) would
    // infer a realm parent path that a Path=/ expiry cannot remove.
    await context.addCookies([{ name: 'round5-local-iam', value: iam, domain: new URL(issuer).hostname,
      path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', () => { runtimeErrors++; });
    return { context, page, actor };
  }
  async function loginWeb(fixture, returnTo) {
    phase = 'web-login-navigation';
    const response = await fixture.page.goto(webOrigin + '/auth/login' + (returnTo ? '?' + new URLSearchParams({ returnTo }) : ''), { waitUntil: 'domcontentloaded' });
    lastDocumentStatus = response?.status();
    phase = 'web-login-return';
    assert(response); await fixture.page.waitForURL(url => url.origin === webOrigin && ['/account', '/contexts'].includes(url.pathname));
    phase = 'web-login-heading';
    await fixture.page.getByRole('heading', { name: /Your account|Personal & organizations/, level: 1 }).waitFor({ state: 'visible' });
    phase = 'web-login-private-html';
    privateAbsent(await fixture.page.content());
    phase = 'web-login-cookie';
    const cookie = (await fixture.context.cookies(webOrigin)).find(value => value.name === 'al-session'); assert(cookie?.httpOnly); assert.equal(cookie.sameSite, 'Lax');
    secrets.add(cookie.value);
    phase = 'web-login-complete';
    return cookie;
  }
  async function loginReference(fixture, finish = true) {
    phase = 'reference-login-navigation';
    const entry = await fixture.page.goto(referenceOrigin + '/login', { waitUntil: 'domcontentloaded' }); lastDocumentStatus = entry?.status();
    phase = 'reference-login-return';
    await fixture.page.waitForURL(url => url.origin === referenceOrigin && ['/', '/account-choice'].includes(url.pathname));
    if (new URL(fixture.page.url()).pathname === '/account-choice') {
      phase = 'reference-local-account-choice';
      await fixture.page.getByRole('heading', { name: 'You are signed into AccessLobby', exact: true }).waitFor({ state: 'visible' });
      if (!finish) return;
      const navigation = fixture.page.waitForURL(referenceOrigin + '/');
      phase = 'reference-local-account-creation';
      await fixture.page.getByRole('button', { name: 'Create my account for this app', exact: true }).click(); await navigation;
    }
    phase = 'reference-cookie';
    const cookie = (await fixture.context.cookies(referenceOrigin)).find(value => value.name === 'ref-session'); assert(cookie?.httpOnly); secrets.add(cookie.value); return cookie;
  }
  const scope = { genuineCodePkce: true, syntheticIssuer: true, liveIam: 'NOT RUN', staging: 'NOT RUN',
    webRecorded: false, referenceRecorded: false, controlsPreserved: false, expiredReplayDenied: false,
    receiptCapabilitiesInUi: 0, runtimeErrors: 0,
    outageGraceRuntime: 'NOT RUN', tokenLifetimeSeconds: 300, observations, outageTiming };
  try {
    await admin.query('CREATE SCHEMA ' + schema); createdSchema = true;
    for (const file of migrationFiles) await pool.query(readFileSync(resolve(root, 'apps/api/migrations', file), 'utf8'));
    const pair = await generateKeyPair('RS256'); privateKey = pair.privateKey; jwk = { ...await exportJWK(pair.publicKey), kid: 'round5-genuine-local', alg: 'RS256', use: 'sig' };
    const clients = new Map();
    issuer = await listen(createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url, issuer);
        if (url.pathname.endsWith('/.well-known/openid-configuration')) return jsonResponse(response, 200, { issuer, jwks_uri: issuer + '/certs', authorization_endpoint: issuer + '/auth', token_endpoint: issuer + '/token', end_session_endpoint: issuer + '/logout' });
        if (url.pathname.endsWith('/certs')) return jsonResponse(response, 200, { keys: [jwk] });
        if (url.pathname.endsWith('/auth')) {
          const q = url.searchParams, client = q.get('client_id'), redirect = q.get('redirect_uri');
          const jar = Object.fromEntries((request.headers.cookie ?? '').split(';').map(value => value.trim().split('=', 2)));
          const actor = iamSessions.get(jar['round5-local-iam']);
          const checks = { client: client === 'accesslobby-web' ? 'web' : clients.has(client) ? 'reference' : 'unknown',
            knownClient: clients.has(client), redirectMatches: clients.get(client) === redirect, actorCookiePresent: Boolean(actor),
            responseType: q.get('response_type') === 'code', pkceMethod: q.get('code_challenge_method') === 'S256',
            challengeShape: /^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') ?? ''), statePresent: Boolean(q.get('state')), noncePresent: Boolean(q.get('nonce')) };
          if (authorizationChecks.length < 32) authorizationChecks.push(checks);
          assert(Object.entries(checks).every(([key, value]) => key === 'client' || value));
          const code = randomBytes(24).toString('base64url'); secrets.add(code);
          codes.set(code, { actor, client, redirect, challenge: q.get('code_challenge'), nonce: q.get('nonce') });
          const destination = new URL(redirect); destination.searchParams.set('state', q.get('state')); destination.searchParams.set('code', code);
          response.writeHead(303, { location: destination.href, 'cache-control': 'no-store' }); return response.end();
        }
        if (url.pathname.endsWith('/token')) {
          if (behavior.token === 'outage') return jsonResponse(response, 503, { error: 'owned_issuer_unavailable' });
          const q = new URLSearchParams((await body(request)).toString()); const entry = codes.get(q.get('code')); codes.delete(q.get('code'));
          const checks = { codeKnown: Boolean(entry), grantType: q.get('grant_type') === 'authorization_code',
            clientMatches: Boolean(entry && q.get('client_id') === entry.client), redirectMatches: Boolean(entry && q.get('redirect_uri') === entry.redirect),
            verifierMatches: Boolean(entry && createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url') === entry.challenge) };
          if (tokenChecks.length < 32) tokenChecks.push(checks);
          assert(Object.values(checks).every(Boolean)); counts.pkce++;
          const access = await mint(entry.actor, entry.client); const identity = await mint(entry.actor, entry.client, entry.client, { nonce: entry.nonce, email_verified: true });
          tokenBehaviors.set(access, entry.actor.fault);
          return jsonResponse(response, 200, { access_token: access, id_token: identity, token_type: 'Bearer', expires_in: entry.actor.ttl });
        }
        if (url.pathname.endsWith('/logout')) {
          const jar = Object.fromEntries((request.headers.cookie ?? '').split(';').map(value => value.trim().split('=', 2)));
          iamSessions.delete(jar['round5-local-iam']);
          const destination = new URL(url.searchParams.get('post_logout_redirect_uri'));
          assert([webOrigin, referenceOrigin].includes(destination.origin) && destination.pathname === '/' &&
            !destination.search && !destination.hash && !destination.username && !destination.password);
          response.writeHead(303, { location: destination.href, 'set-cookie': 'round5-local-iam=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0', 'cache-control': 'no-store' });
          return response.end();
        }
        return jsonResponse(response, 404, { error: 'synthetic_endpoint_only' });
      })().catch(() => { if (!response.headersSent) jsonResponse(response, 400, { error: 'synthetic_request_rejected' }); else response.end(); });
    }));
    issuer += '/realms/accesslobby-first-party';
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [owner.id]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, owner.subject, owner.id]);
    const referenceClient = 'round5-reference-' + randomBytes(6).toString('hex');
    const app = await new ApplicationStore(pool, []).request(owner.id, { name: 'Round five genuine reference app', clientId: referenceClient,
      redirectUri: 'https://round5-receipt.example.test/callback', logoutUri: 'https://round5-receipt.example.test/', visibility: 'hidden', admission: 'authenticated_open' });
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=clock_timestamp(),origin_verified_at=clock_timestamp(),origin_verified_host=$2,review_reference='round5-synthetic-active' WHERE id=$1", [app.id, app.originVerificationHost]);
    const apiPort = await port(); apiOrigin = 'http://127.0.0.1:' + apiPort;
    const apiChild = start(['dist/main.js'], resolve(root, 'apps/api'), { DATABASE_URL: database.href, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api',
      ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: String(apiPort), GIT_SHA: 'round5-synthetic-local' });
    await ready(apiOrigin + '/health/ready', apiChild);
    proxyOrigin = await listen(createServer((request, response) => {
      void (async () => {
        const path = new URL(request.url, 'http://127.0.0.1').pathname;
        const requestStarted = Date.now();
        const capability = request.headers.authorization?.startsWith('PeerSession ') ? request.headers.authorization.slice('PeerSession '.length) : undefined;
        if (path === '/v1/me' && request.headers['x-accesslobby-session-receipt'] === '1' && behavior.newIdentity === 'outage') {
          return jsonResponse(response, 503, { error: 'owned_identity_unavailable' });
        }
        if (path === '/v1/peer-sessions/status') {
          counts.status++;
          const mode = statusModes.get(capability) ?? behavior.status;
          if (mode === 'outage') return jsonResponse(response, 503, { error: 'owned_status_unavailable' });
          if (mode === 'hang') {
            const timer = setTimeout(() => { if (!response.destroyed) jsonResponse(response, 503, { error: 'owned_status_timeout' }); }, 7000);
            timers.push(timer); response.once('close', () => clearTimeout(timer)); return;
          }
        }
        const bytes = await body(request); const headers = { ...request.headers }; delete headers.host; delete headers.connection; delete headers['content-length'];
        const upstream = await fetch(apiOrigin + request.url, { method: request.method, headers,
          ...(bytes.length ? { body: bytes } : {}), redirect: 'manual', signal: AbortSignal.timeout(6000) });
        let content = Buffer.from(await upstream.arrayBuffer());
        if (path === '/v1/peer-sessions/status' && upstream.ok) {
          const value = JSON.parse(content.toString()), observed = receiptRecords.get(capability);
          if (observed && value.active === true) observed.lastSuccessStarted = requestStarted;
        }
        if (path === '/v1/me' && upstream.ok && request.headers['x-accesslobby-session-receipt'] === '1') {
          const value = JSON.parse(content.toString()); const token = request.headers.authorization?.slice('Bearer '.length); const fault = tokenBehaviors.get(token);
          if (value.peerSession) {
            secrets.add(value.peerSession.receipt); secrets.add(hash(value.peerSession.receipt));
            receipts.set(value.peerSession.receipt, value.peerSession);
            receiptRecords.set(value.peerSession.receipt, { role: tokenActors.get(token)?.role ?? 'unknown',
              expiresAt: value.peerSession.expiresAt, lastSuccessStarted: requestStarted });
            const client = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).azp;
            if (client === 'accesslobby-web') counts.negotiatedWeb++; else counts.negotiatedReference++;
          }
          if (fault === 'omit') delete value.peerSession;
          if (fault === 'malformed') value.peerSession = null;
          content = Buffer.from(JSON.stringify(value));
        }
        const outgoing = Object.fromEntries(upstream.headers); delete outgoing['content-length']; delete outgoing['content-encoding'];
        response.writeHead(upstream.status, outgoing); response.end(content);
      })().catch(() => { if (!response.headersSent) jsonResponse(response, 503, { error: 'synthetic_proxy_unavailable' }); else response.end(); });
    }));
    const webPort = await port(), referencePort = await port(); webOrigin = 'http://127.0.0.1:' + webPort; referenceOrigin = 'http://127.0.0.1:' + referencePort;
    clients.set('accesslobby-web', webOrigin + '/auth/callback'); clients.set(referenceClient, referenceOrigin + '/callback');
    const standalone = resolve(root, 'apps/web/.next/standalone/apps/web');
    cpSync(resolve(root, 'apps/web/public'), resolve(standalone, 'public'), { recursive: true }); cpSync(resolve(root, 'apps/web/.next/static'), resolve(standalone, '.next/static'), { recursive: true });
    let webChild = start([resolve(standalone, 'server.js')], root, { WEB_BASE_URL: webOrigin, API_INTERNAL_URL: proxyOrigin, OIDC_ISSUER: issuer,
      OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: signingKey.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1', PORT: String(webPort), NEXT_TELEMETRY_DISABLED: '1' });
    const referenceChild = start(['server.mjs'], resolve(root, 'examples/reference-consumer'), { CONSUMER_ORIGIN: referenceOrigin,
      OIDC_ISSUER: issuer, OIDC_CLIENT_ID: referenceClient, ACCESSLOBBY_API_URL: proxyOrigin, PORT: String(referencePort),
      PUBLIC_REGISTRATION_ENABLED: 'false', APP_ENTRY_REQUIRED: 'true', GRANTED_PERSON_IDS: owner.id });
    await Promise.all([ready(webOrigin + '/manifest.webmanifest', webChild), ready(referenceOrigin + '/health/ready', referenceChild)]);
    const webA = await browserFor(actors.webA), reference = await browserFor(actors.reference);
    const timeoutWeb = await browserFor(actors.timeoutWeb), timeoutReference = await browserFor(actors.timeoutReference);
    const fixtures = { webA, reference, timeoutWeb, timeoutReference };
    const saved = {}, capabilities = {}, baselineByRole = {};
    const protectedPath = role => role.toLowerCase().includes('reference') ? '/private' : '/account';
    const siteOrigin = role => protectedPath(role) === '/private' ? referenceOrigin : webOrigin;
    async function probe(role, expected, document = true) {
      phase = 'receipt-probe-' + role;
      const fixture = fixtures[role], started = Date.now();
      const response = document
        ? await fixture.page.goto(siteOrigin(role) + protectedPath(role), { waitUntil: 'domcontentloaded', timeout: 15000 })
        : await fixture.context.request.get(siteOrigin(role) + protectedPath(role), { maxRedirects: 0, timeout: 15000 });
      const actual = response.status();
      const headers = response.headers();
      const observed = { role, expected, actual, elapsedFromLastSuccessMs: Date.now() - (baselineByRole[role] ?? started),
        durationMs: Date.now() - started, noCookieWrite: !headers['set-cookie'], noStore: /no-store/.test(headers['cache-control'] ?? '') };
      observations.push(observed);
      assert.equal(actual, expected, 'Protected request returned an unexpected receipt state');
      assert(observed.noCookieWrite && observed.noStore, 'Protected reads must not mutate cookies or cache authentication');
      if (expected === 200 && document) {
        assert.equal(new URL(fixture.page.url()).pathname, protectedPath(role), 'A public redirect is not authenticated access');
        await fixture.page.getByRole('heading', { name: protectedPath(role) === '/private' ? 'Protected resource' : 'Your account', exact: true })
          .waitFor({ state: 'visible' });
      }
      privateAbsent(document ? await fixture.page.content() : await response.text());
      return observed;
    }
    async function cacheProof(fixture) {
      const result = await fixture.page.evaluate(async () => {
        let forbidden = 0, entries = 0;
        for (const key of await caches.keys()) {
          const cache = await caches.open(key);
          for (const request of await cache.keys()) {
            entries++;
            const path = new URL(request.url).pathname;
            if (!(path.startsWith('/_next/static/') || path.startsWith('/icons/') || path === '/offline.html')) forbidden++;
          }
        }
        return { controlled: Boolean(navigator.serviceWorker.controller), forbidden, entries };
      });
      assert(result.controlled, 'Real activated worker must control the protected browser');
      assert.equal(result.forbidden, 0, 'Worker cached private authority');
      return result;
    }
    async function unchangedCookie(role) {
      const name = protectedPath(role) === '/private' ? 'ref-session' : 'al-session';
      const current = (await fixtures[role].context.cookies(siteOrigin(role))).find(cookie => cookie.name === name);
      assert(current && current.value === saved[role].value, 'An outage changed the existing local cookie');
    }
    function capabilityFor(role) {
      const match = [...receiptRecords].find(([, value]) => value.role === role);
      assert(match, 'Genuine negotiated receipt missing'); return match[0];
    }

    await check('production receipt fixture establishes genuine Code PKCE sessions and activated service worker', async () => {
      saved.webA = await loginWeb(webA); saved.reference = await loginReference(reference);
      saved.timeoutWeb = await loginWeb(timeoutWeb); saved.timeoutReference = await loginReference(timeoutReference);
      for (const role of Object.keys(fixtures)) capabilities[role] = capabilityFor(role);
      await webA.page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 20000 });
      await timeoutWeb.page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 20000 });
      scope.workerBefore = await cacheProof(webA);
      const { payload } = await jwtDecrypt(saved.webA.value, signingKey);
      const envelope = receiptEnvelope(payload);
      assert(payload.exp <= envelope.peerSession.expiresAt && payload.exp <= Math.floor(Date.now() / 1000) + 300);
      scope.webRecorded = scope.referenceRecorded = true;
    });

    const shared = await browserFor(actors.shared);
    await check('site-only logout preserves shared browser SSO while shared logout records only its browser marker', async () => {
      await loginWeb(shared); const before = await loginReference(shared);
      const local = await shared.context.request.post(referenceOrigin + '/logout', { maxRedirects: 0,
        headers: { origin: referenceOrigin }, form: { scope: 'current' } });
      assert.equal(local.status(), 303);
      // Logout retires the captured server handle. A late Set-Cookie deletion
      // could erase a newer callback, so prove denial using the real retained
      // browser cookie instead of requiring its physical removal.
      assert(!local.headersArray().some(header => header.name.toLowerCase() === 'set-cookie'));
      assert.equal((await shared.context.cookies(referenceOrigin)).find(cookie => cookie.name === 'ref-session')?.value, before.value);
      assert.equal((await shared.context.request.get(referenceOrigin + '/private', { maxRedirects: 0 })).status(), 401);
      assert((await shared.context.cookies(issuer)).some(cookie => cookie.name === 'round5-local-iam'));
      assert.equal((await shared.context.request.get(webOrigin + '/account', { maxRedirects: 0 })).status(), 200);
      assert.equal((await fetch(referenceOrigin + '/private', { headers: { cookie: 'ref-session=' + before.value } })).status, 401);
      const after = await loginReference(shared); assert(after.value !== before.value);
      assert.equal((await shared.context.request.get(referenceOrigin + '/private', { maxRedirects: 0 })).status(), 200);
      const logoutToken = async (sid, audience = referenceClient) => {
        secrets.add(sid);
        const token = await new SignJWT({ sid, sub: actors.shared.subject, jti: randomUUID(),
          events: { 'http://schemas.openid.net/event/backchannel-logout': {} } })
          .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setAudience(audience)
          .setIssuedAt().setExpirationTime('2m').sign(privateKey);
        secrets.add(token); return token;
      };
      const notify = token => shared.context.request.post(referenceOrigin + '/backchannel-logout', {
        form: { logout_token: token }, maxRedirects: 0,
      });
      assert.equal((await notify('invalid')).status(), 400);
      assert.equal((await notify(await logoutToken(actors.shared.sid, 'different-client'))).status(), 400);
      const unrelated = await logoutToken('private-unrelated-sid-' + randomUUID());
      assert.equal((await notify(unrelated)).status(), 200);
      assert.equal((await notify(unrelated)).status(), 400);
      assert.equal((await shared.context.request.get(referenceOrigin + '/private')).status(), 200);
      const matching = await logoutToken(actors.shared.sid);
      assert.equal((await notify(matching)).status(), 200);
      assert.equal((await notify(matching)).status(), 400);
      assert.equal((await shared.context.request.get(referenceOrigin + '/private')).status(), 401);
      assert.equal((await shared.context.request.get(webOrigin + '/account', { maxRedirects: 0 })).status(), 200);
      await loginReference(shared);
      scope.targetedSignedBackchannel = scope.invalidReplayUnrelatedPreserved = true;
      const logout = await shared.context.request.post(webOrigin + '/auth/logout', { maxRedirects: 0,
        headers: { origin: webOrigin }, form: { scope: 'all' } });
      phase = 'shared-logout-marker-response';
      assert.equal(logout.status(), 303);
      phase = 'shared-issuer-logout-navigation';
      const ended = await shared.page.goto(logout.headers().location, { waitUntil: 'domcontentloaded' });
      assert.equal(ended.status(), 200);
      phase = 'shared-issuer-cookie-removal';
      assert(!(await shared.context.cookies(issuer)).some(cookie => cookie.name === 'round5-local-iam'));
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [issuer, actors.shared.sid])).rows[0].count, 1);
      for (const actor of [actors.webA, actors.reference]) assert.equal((await pool.query('SELECT count(*)::int AS count FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [issuer, actor.sid])).rows[0].count, 0);
      scope.siteOnlyPreservesSso = scope.sharedBrowserMarker = true;
    });

    const shortWeb = await browserFor(actors.shortWeb), shortReference = await browserFor(actors.shortReference);
    const shortWebCookie = await loginWeb(shortWeb), shortReferenceCookie = await loginReference(shortReference);
    const webB = await browserFor(actors.webB), referenceControl = await browserFor(actors.referenceControl);
    const webControlCookie = await loginWeb(webB), referenceControlCookie = await loginReference(referenceControl); // Controls authenticate last.
    async function assertControls() {
      for (const [fixture, origin, path, name, savedCookie, role] of [
        [webB, webOrigin, '/account', 'al-session', webControlCookie, 'webB'],
        [referenceControl, referenceOrigin, '/private', 'ref-session', referenceControlCookie, 'referenceControl'],
      ]) {
        const response = await fixture.context.request.get(origin + path, { maxRedirects: 0 });
        assert.equal(response.status(), 200, 'A redirect or public landing is not an independent valid control');
        assert.equal(new URL(response.url()).pathname, path);
        const content = await response.text(); privateAbsent(content);
        assert.match(content, path === '/account' ? /Your account/ : /Protected resource/);
        const current = (await fixture.context.cookies(origin)).find(cookie => cookie.name === name);
        assert(current && current.value === savedCookie.value, 'A control cookie was replaced instead of surviving');
        const remaining = receiptRecords.get(capabilityFor(role)).expiresAt * 1000 - Date.now();
        assert(remaining > 0, 'Independent control authentication expired during the test');
        scope.controlMinimumValidityRemainingMs = Math.min(scope.controlMinimumValidityRemainingMs ?? Infinity, remaining);
      }
    }

    await check('actual short signed expiry permits protected access before its deadline and rejects saved-cookie replay immediately after', async () => {
      const webExpiry = receiptRecords.get(capabilityFor('shortWeb')).expiresAt * 1000;
      const referenceExpiry = receiptRecords.get(capabilityFor('shortReference')).expiresAt * 1000;
      await waitUntil(Math.min(webExpiry, referenceExpiry) - 1500);
      assert.equal((await shortWeb.context.request.get(webOrigin + '/account', { maxRedirects: 0 })).status(), 200);
      assert.equal((await shortReference.context.request.get(referenceOrigin + '/private', { maxRedirects: 0 })).status(), 200);
      await waitUntil(Math.max(webExpiry, referenceExpiry) + 150);
      await shortWeb.context.addCookies([{ ...shortWebCookie, expires: -1 }]);
      await shortReference.context.addCookies([{ ...shortReferenceCookie, expires: -1 }]);
      const pkceBeforeExpiredRead = counts.pkce;
      const expiredWeb = await shortWeb.context.request.get(webOrigin + '/account', { maxRedirects: 0 });
      assert.equal(expiredWeb.status(), 200); assert.match(expiredWeb.headers()['cache-control'] ?? '', /private.*no-store/);
      const expiredPage = await expiredWeb.text(); privateAbsent(expiredPage);
      assert(expiredPage.includes('<h1>Sign in to continue</h1>'));
      assert(!expiredPage.includes('<h1>Your account</h1>') && !expiredPage.includes(owner.id));
      assert(expiredPage.includes('href="/auth/login?returnTo=%2Faccount"'));
      assert.equal(expiredWeb.headers()['set-cookie'], undefined); assert.equal(counts.pkce, pkceBeforeExpiredRead);
      assert.equal((await shortReference.context.request.get(referenceOrigin + '/private', { maxRedirects: 0 })).status(), 401);
      scope.expiryObservedAfterDeadlineMs = { web: Date.now() - webExpiry, reference: Date.now() - referenceExpiry };
      scope.expiredReplayDenied = true;
      await assertControls();
    });

    await check('real thirty-second status refresh establishes the outage baseline and misses no shared logout marker', async () => {
      const latest = Math.max(...Object.values(capabilities).map(capability => receiptRecords.get(capability).lastSuccessStarted));
      await waitUntil(latest + 31000);
      await Promise.all(Object.keys(fixtures).map(role => probe(role, 200)));
      for (const role of Object.keys(fixtures)) baselineByRole[role] = receiptRecords.get(capabilities[role]).lastSuccessStarted;
      const sharedResult = await shared.context.request.get(referenceOrigin + '/private', { maxRedirects: 0 });
      assert.equal(sharedResult.status(), 401, 'Missed backchannel must reconcile the shared browser marker');
      await assertControls();
      outageTiming.lostSignalAt = new Date().toISOString(); outageTiming.lostSignalMs = Date.now();
      outageTiming.baselineSpreadMs = Math.max(...Object.values(baselineByRole)) - Math.min(...Object.values(baselineByRole));
      for (const role of Object.keys(fixtures)) statusModes.set(capabilities[role], 'outage');
    });

    await check('new identity and issuer dependency failures create no new local authentication', async () => {
      for (const fault of ['newIdentity', 'token']) {
        behavior[fault] = 'outage';
        try {
          const failedWeb = await browserFor(actors.failedWeb), failedReference = await browserFor(actors.failedReference);
          const failed = await failedWeb.page.goto(webOrigin + '/auth/login', { waitUntil: 'domcontentloaded' });
          assert(failed); await failedWeb.page.waitForURL(url => url.origin === webOrigin && url.pathname === '/' && url.searchParams.has('error'));
          assert(!(await failedWeb.context.cookies(webOrigin)).some(cookie => cookie.name === 'al-session'));
          const referenceFailed = await failedReference.page.goto(referenceOrigin + '/login', { waitUntil: 'domcontentloaded' });
          assert.equal(referenceFailed.status(), 502);
          assert(!(await failedReference.context.cookies(referenceOrigin)).some(cookie => ['ref-session', 'ref-pending'].includes(cookie.name)));
          privateAbsent(await failedWeb.page.content()); privateAbsent(await failedReference.page.content());
        } finally { behavior[fault] = 'normal'; }
      }
      scope.newAuthorityFailsClosed = true;
    });

    const firstSuccess = Math.min(...Object.values(baselineByRole)), lastSuccess = Math.max(...Object.values(baselineByRole));
    await check('real HTTP outage preserves bounded grace at thirty and sixty seconds with an independent valid control', async () => {
      await waitUntil(lastSuccess + 30200);
      await Promise.all(Object.keys(fixtures).map(role => probe(role, 200)));
      await assertControls();
      await waitUntil(lastSuccess + 60400);
      await Promise.all(['webA', 'reference'].map(role => probe(role, 200)));
      for (const role of Object.keys(fixtures)) await unchangedCookie(role);
    });

    await check('actual held status timeouts consume the full ninety-second grace and never extend protected access', async () => {
      await waitUntil(firstSuccess + 88200);
      for (const role of ['timeoutWeb', 'timeoutReference']) statusModes.set(capabilities[role], 'hang');
      const pending = Promise.all(['timeoutWeb', 'timeoutReference'].map(role => probe(role, 503, false)));
      await waitUntil(firstSuccess + 88600);
      const near = await Promise.all(['webA', 'reference'].map(role => probe(role, 200)));
      assert(near.every(value => value.elapsedFromLastSuccessMs < 90000));
      await waitUntil(Math.max(lastSuccess + 90000, outageTiming.lostSignalMs + 90000) + 100);
      await Promise.all(['webA', 'reference'].map(role => probe(role, 503)));
      outageTiming.observedOutageMs = Date.now() - outageTiming.lostSignalMs;
      assert(outageTiming.observedOutageMs >= 90000, 'Full ninety seconds of real outage must elapse');
      const timedOut = await pending;
      assert(timedOut.every(value => value.actual === 503 && value.durationMs < 6500 && value.elapsedFromLastSuccessMs >= 90000));
      for (const role of Object.keys(fixtures)) await unchangedCookie(role);
      await assertControls();
      for (const fixture of [webA, reference, webB, referenceControl]) assert((await fixture.context.cookies(issuer)).some(cookie => cookie.name === 'round5-local-iam'));
      scope.workerAfterDenial = await cacheProof(webA);
      scope.outageGraceRuntime = 'PASS'; scope.controlsPreserved = true;
    });

    await check('a real cold web server cannot reset outage grace and recovery resumes the same cookies without renewed authentication', async () => {
      const beforePkce = counts.pkce;
      await stop(webChild);
      webChild = start([resolve(standalone, 'server.js')], root, { WEB_BASE_URL: webOrigin, API_INTERNAL_URL: proxyOrigin, OIDC_ISSUER: issuer,
        OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: signingKey.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', NODE_ENV: 'production',
        HOSTNAME: '127.0.0.1', PORT: String(webPort), NEXT_TELEMETRY_DISABLED: '1' });
      await ready(webOrigin + '/manifest.webmanifest', webChild);
      await probe('webA', 503);
      const restoredAt = Date.now();
      for (const role of Object.keys(fixtures)) statusModes.set(capabilities[role], 'normal');
      await waitUntil(restoredAt + 31000);
      await Promise.all(Object.keys(fixtures).map(role => probe(role, 200)));
      for (const role of Object.keys(fixtures)) await unchangedCookie(role);
      assert.equal(counts.pkce, beforePkce, 'Service recovery must not masquerade as silent fresh authentication');
      scope.workerAfterRecovery = await cacheProof(webA);
      scope.coldWorkerDoesNotResetGrace = scope.sameCookieRecovery = true;
    });

    await check('fresh genuine authentication after recovery replaces its old cookie and preserves independent controls', async () => {
      const fresh = await loginWeb(webA), freshReference = await loginReference(reference);
      assert(fresh.value !== saved.webA.value && freshReference.value !== saved.reference.value);
      await assertControls();
      scope.freshLoginAfterRecovery = true;
    });
    assert.equal(runtimeErrors, 0, 'Receipt runtime emitted an unexpected browser exception');
    scope.runtimeErrors = runtimeErrors; scope.pkceExchanges = counts.pkce; scope.actualStatusRequests = counts.status;
    return scope;
  } catch (error) {
    const kind = ['AssertionError', 'TimeoutError', 'Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'].includes(error?.name) ? error.name : 'Error';
    const primitive = value => ['number', 'boolean'].includes(typeof value) ? value : undefined;
    const frames = [...String(error?.stack ?? '').matchAll(/production-receipt-failure\.mjs:(\d+):(\d+)/g)].slice(0, 4)
      .map(match => ({ line: Number(match[1]), column: Number(match[2]) }));
    console.error('Production receipt diagnostic ' + JSON.stringify({ kind, phase, actual: primitive(error?.actual), expected: primitive(error?.expected), counts, runtimeErrors, frames }));
    throw new Error('Production receipt qualification failed (' + kind + ')');
  } finally {
    for (const timer of timers) clearTimeout(timer);
    for (const context of contexts) await context.close().catch(() => {});
    for (const child of [...children].reverse()) await stop(child);
    assert(children.every(child => child.exitCode !== null || child.signalCode), 'Owned runtime child cleanup must be observed');
    for (const server of [...servers].reverse()) await close(server);
    await pool.end();
    if (createdSchema) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    assert.equal((await admin.query('SELECT count(*)::int AS count FROM pg_namespace WHERE nspname=$1', [schema])).rows[0].count, 0);
    await admin.end();
    scope.cleanupOwned = true;
  }
}

async function main() {
  const { chromium } = await import('playwright');
  const checks = [], observedAt = new Date().toISOString(), started = performance.now();
  let browser, summary, result = 'FAIL';
  const sourcePaths = ['examples/reference-consumer/peer-sessions.mjs', 'examples/reference-consumer/server.mjs', 'apps/web/lib/session-receipt.ts',
    'infra/scripts/production-receipt-failure.mjs'];
  const sources = Object.fromEntries(sourcePaths.map(path => [path, hash(readFileSync(resolve(root, path)))]));
  const noPrivateValues = value => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    assert(!/"(?:subject|sid|receipt|receipt_hash|accessToken|access_token|id_token|refresh_token)"\s*:/.test(text), 'Private field reached fixture output');
    assert(!/(?:Bearer eyJ|PeerSession [A-Za-z0-9_-]{43})/.test(text), 'Authorization header reached fixture output');
  };
  try {
    browser = await chromium.launch({ ...(process.env.UI_BROWSER_EXECUTABLE ? { executablePath: process.env.UI_BROWSER_EXECUTABLE,
      args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    summary = await runProductionReceiptFailure({ browser, noPrivateValues, check: async (name, work) => {
      const began = performance.now();
      try { await work(); checks.push({ name, result: 'PASS', elapsedMs: Math.round(performance.now() - began) }); console.log('PASS ' + name); }
      catch (error) { checks.push({ name, result: 'FAIL', elapsedMs: Math.round(performance.now() - began) }); throw error; }
    } });
    result = 'PASS';
  } catch { process.exitCode = 1; console.error('FAIL production receipt failure qualification; categorical diagnostics above'); }
  finally {
    await browser?.close().catch(() => {});
    const sourceUnchanged = sourcePaths.every(path => hash(readFileSync(resolve(root, path))) === sources[path]);
    if (!sourceUnchanged) { result = 'FAIL'; process.exitCode = 1; }
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const report = { contract: 'accesslobby.production-receipt-failure.v1', observedAt, completedAt: new Date().toISOString(),
      observedElapsedMs: Math.round(performance.now() - started), result, source, dirtyCandidate: true, sourceUnchanged, sources,
      environment: 'isolated owned PostgreSQL17/current API/production Next/Chromium; disposable local signed issuer; no live IAM or staging', checks, summary };
    noPrivateValues(report);
    const directory = resolve(root, 'artifacts/production-receipt-failure'); mkdirSync(directory, { recursive: true });
    const content = JSON.stringify(report, null, 2) + '\n';
    writeFileSync(resolve(directory, 'report-' + observedAt.replace(/[:.]/g, '-') + '.json'), content);
    writeFileSync(resolve(directory, 'report.json'), content);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
