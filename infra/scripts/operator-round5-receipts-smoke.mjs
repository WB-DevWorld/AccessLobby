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
import { cpSync, readFileSync } from 'node:fs';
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

export async function runRound5ReceiptSmoke({ browser, check, noPrivateValues }) {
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
  const behavior = { status: 'normal' };
  let heldStatus;
  const counts = { pkce: 0, negotiatedWeb: 0, negotiatedReference: 0, status: 0 };
  const authorizationChecks = [], tokenChecks = [];
  const owner = { id: randomUUID(), subject: 'private-round5-code-subject-' + randomUUID() };
  const actors = Object.fromEntries(['webA', 'webB', 'reference', 'referenceControl', 'shortWeb', 'shortReference', 'legacyWeb', 'legacyReference', 'malformedWeb', 'malformedReference', 'pending'].map(name => [name, {
    ...owner, sid: 'private-round5-code-sid-' + randomUUID(), ttl: name.startsWith('short') ? 8 : 600,
    fault: name.startsWith('legacy') ? 'omit' : name.startsWith('malformed') ? 'malformed' : 'normal',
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
  async function api(path, actor = actors.webB, options = {}) {
    const token = await mint(actor, 'accesslobby-web');
    const response = await fetch(apiOrigin + path, { ...options, headers: {
      authorization: 'Bearer ' + token, ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers,
    }, signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, 200, 'Unexpected genuine receipt API status'); assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value); return value;
  }
  let privateKey, jwk;
  async function mint(actor, client, audience = 'accesslobby-api', extra = {}) {
    const token = await new SignJWT({ azp: client, sid: actor.sid, ...extra }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(issuer).setSubject(actor.subject).setAudience(audience).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + actor.ttl).sign(privateKey);
    secrets.add(token); return token;
  }
  async function browserFor(actor) {
    const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
    const iam = randomBytes(24).toString('base64url'); iamSessions.set(iam, actor); secrets.add(iam);
    await context.addCookies([{ name: 'round5-local-iam', value: iam, url: issuer, httpOnly: true, sameSite: 'Lax' }]);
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
  function holdStatus(receipt) {
    let reached, release;
    const entered = new Promise(resolve => { reached = resolve; });
    const finished = new Promise(resolve => { release = resolve; });
    heldStatus = { receipt, reached, finished };
    return { entered, release };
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
  async function nativeEnd(page, handle) {
    await page.goto(webOrigin + '/security', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Recorded app sessions', exact: true }).waitFor({ state: 'visible' });
    const card = page.locator(`input[name="handle"][value="${handle}"]`).locator('xpath=ancestor::section[1]');
    await card.locator('details > summary').click();
    await card.getByLabel('Confirm ending this recorded session', { exact: true }).check();
    const navigation = page.waitForURL('**/security?notice=ended');
    await card.getByRole('button', { name: 'End recorded session', exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Confirm this change' });
    await dialog.waitFor({ state: 'visible' }); await dialog.getByRole('button', { name: 'Confirm change', exact: true }).click(); await navigation;
  }
  const scope = { genuineCodePkce: true, syntheticIssuer: true, liveIam: 'NOT RUN', staging: 'NOT RUN',
    webRecorded: false, referenceRecorded: false, selectiveEnding: false, controlsPreserved: false, expiredReplayDenied: false,
    absentLegacy: false, malformedRefused: false, receiptCapabilitiesInUi: 0, runtimeErrors: 0,
    outageGraceRuntime: 'NOT RUN; deterministic client tests cover the full90second policy' };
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
        if (url.pathname.endsWith('/logout')) return jsonResponse(response, 200, { syntheticIamSessionPreserved: true });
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
        if (path === '/v1/peer-sessions/status') {
          counts.status++;
          if (heldStatus && request.headers.authorization === 'PeerSession ' + heldStatus.receipt) {
            const held = heldStatus; heldStatus = undefined; held.reached(); await held.finished;
          }
          if (behavior.status === 'outage') return jsonResponse(response, 503, { error: 'synthetic_storage_unavailable' });
        }
        const bytes = await body(request); const headers = { ...request.headers }; delete headers.host; delete headers.connection; delete headers['content-length'];
        const upstream = await fetch(apiOrigin + request.url, { method: request.method, headers,
          ...(bytes.length ? { body: bytes } : {}), redirect: 'manual', signal: AbortSignal.timeout(6000) });
        let content = Buffer.from(await upstream.arrayBuffer());
        if (path === '/v1/me' && upstream.ok && request.headers['x-accesslobby-session-receipt'] === '1') {
          const value = JSON.parse(content.toString()); const token = request.headers.authorization?.slice('Bearer '.length); const fault = tokenBehaviors.get(token);
          if (value.peerSession) {
            secrets.add(value.peerSession.receipt); secrets.add(hash(value.peerSession.receipt));
            receipts.set(value.peerSession.receipt, value.peerSession);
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
    const webChild = start([resolve(standalone, 'server.js')], root, { WEB_BASE_URL: webOrigin, API_INTERNAL_URL: proxyOrigin, OIDC_ISSUER: issuer,
      OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: signingKey.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1', PORT: String(webPort), NEXT_TELEMETRY_DISABLED: '1' });
    const referenceChild = start(['server.mjs'], resolve(root, 'examples/reference-consumer'), { CONSUMER_ORIGIN: referenceOrigin,
      OIDC_ISSUER: issuer, OIDC_CLIENT_ID: referenceClient, ACCESSLOBBY_API_URL: proxyOrigin, PORT: String(referencePort),
      PUBLIC_REGISTRATION_ENABLED: 'false', APP_ENTRY_REQUIRED: 'true', GRANTED_PERSON_IDS: owner.id });
    await Promise.all([ready(webOrigin + '/manifest.webmanifest', webChild), ready(referenceOrigin + '/health/ready', referenceChild)]);
    const webA = await browserFor(actors.webA), webB = await browserFor(actors.webB);
    const reference = await browserFor(actors.reference), control = await browserFor(actors.referenceControl);
    let savedWeb, savedReference, shortWebCookie, shortReferenceCookie, oldWebReceipt;

    await check('round5 genuine local web and reference callbacks perform Code PKCE and record their own actual API receipt sessions', async () => {
      savedWeb = await loginWeb(webA); await loginWeb(webB); savedReference = await loginReference(reference); await loginReference(control);
      const { payload } = await jwtDecrypt(savedWeb.value, signingKey);
      const envelope = receiptEnvelope(payload); assert(receipts.has(envelope.peerSession.receipt));
      oldWebReceipt = envelope.peerSession.receipt;
      assert(payload.exp <= envelope.peerSession.expiresAt); assert(payload.exp <= Math.floor(Date.now() / 1000) + 600);
      scope.rollbackReaderDenied = true;
      const listing = await api('/v1/account/sessions'); assert.equal(listing.sessions.length, 4);
      assert.equal(listing.sessions.filter(row => row.clientId === 'accesslobby-web').length, 2);
      assert.equal(listing.sessions.filter(row => row.clientId === referenceClient).length, 2);
      assert.equal(listing.sessions.filter(row => row.currentBrowser).length, 1);
      const response = await reference.context.request.get(referenceOrigin + '/private'); assert.equal(response.status(), 200); assert.match(response.headers()['cache-control'] ?? '', /no-store/); privateAbsent(await response.text());
      assert(counts.pkce >= 4 && counts.negotiatedWeb >= 2 && counts.negotiatedReference >= 2); scope.webRecorded = true; scope.referenceRecorded = true;
    });

    const shortWeb = await browserFor(actors.shortWeb), shortReference = await browserFor(actors.shortReference);
    await check('round5 genuine callbacks cap their local authentication to actual short signed receipt expiry', async () => {
      shortWebCookie = await loginWeb(shortWeb); shortReferenceCookie = await loginReference(shortReference);
      const { payload } = await jwtDecrypt(shortWebCookie.value, signingKey); assert(payload.exp <= receiptEnvelope(payload).peerSession.expiresAt);
      assert(payload.exp <= Math.floor(Date.now() / 1000) + 8);
    });
    const sessions = await api('/v1/account/sessions');
    const webTarget = sessions.sessions.find(row => row.clientId === 'accesslobby-web' && !row.currentBrowser && new Date(row.expiresAt).getTime() > Date.now() + 30000);
    // Select by actual stored sid only inside the fixture; never expose sid or
    // receipt capability to the browser or its form.
    const refAnchor = await pool.query('SELECT min(console_handle::text)::uuid AS handle FROM peer_session_receipts WHERE issuer=$1 AND sid=$2 AND client_id=$3', [issuer, actors.reference.sid, referenceClient]);
    assert(webTarget && refAnchor.rows[0].handle);
    await check('round5 ordinary browser natively ends only selected older genuine web and reference records', async () => {
      await nativeEnd(webB.page, webTarget.handle); await nativeEnd(webB.page, refAnchor.rows[0].handle);
      const left = await api('/v1/account/sessions'); assert(!left.sessions.some(row => row.handle === webTarget.handle || row.handle === refAnchor.rows[0].handle));
      assert.equal((await webB.context.request.get(webOrigin + '/account')).status(), 200);
      assert.equal((await control.context.request.get(referenceOrigin + '/private')).status(), 200); scope.selectiveEnding = true;
    });
    // One real30second policy interval covers both independent clients and
    // actual short-expiry replay. No clock, cookie or receipt is forged here.
    await new Promise(resolve => setTimeout(resolve, 31000));
    await check('round5 actual receipt rechecks deny ended sessions without ending the control browser client or IAM cookie', async () => {
      // Hold the exact old capability's real status request until a genuine
      // fresh callback has replaced its cookie. The released upstream401 must
      // not emit Set-Cookie and erase the newer login.
      const held = holdStatus(oldWebReceipt);
      const pendingOldResponse = webA.context.request.get(webOrigin + '/account', { maxRedirects: 0 });
      await Promise.race([held.entered, new Promise((_, reject) => setTimeout(() => reject(new Error('Expected old genuine receipt status request')), 10000))]);
      let freshCookie;
      try { freshCookie = await loginWeb(webA); } finally { held.release(); }
      const webResult = await pendingOldResponse;
      assert.equal(webResult.status(), 303); assert.match(webResult.headers()['cache-control'] ?? '', /no-store/);
      assert.equal(new URL(webResult.headers().location, webOrigin).searchParams.get('notice'), 'session_ended');
      assert.equal(webResult.headers()['set-cookie'], undefined, 'A stale denied read must not clear a fresh login cookie');
      assert((await webA.context.cookies(webOrigin)).find(cookie => cookie.name === 'al-session')?.value === freshCookie.value,
        'An old denied response changed the fresh authentication cookie');
      assert.equal((await webA.context.request.get(webOrigin + '/account')).status(), 200);
      const referenceResult = await reference.context.request.get(referenceOrigin + '/private'); assert.equal(referenceResult.status(), 401); privateAbsent(await referenceResult.text());
      await webB.page.goto(webOrigin + '/account', { waitUntil: 'domcontentloaded' }); await webB.page.getByRole('heading', { name: 'Your account', exact: true }).waitFor({ state: 'visible' });
      assert.equal((await control.context.request.get(referenceOrigin + '/private')).status(), 200);
      for (const fixture of [webA, webB, reference, control]) assert((await fixture.context.cookies(issuer)).some(cookie => cookie.name === 'round5-local-iam'));
      // Reinstall the exact old opaque cookies. A late response or browser
      // replay cannot recreate the deleted central association/local entry.
      const oldReplay = await browserFor(actors.webA); await oldReplay.context.addCookies([savedWeb]); await reference.context.addCookies([savedReference]);
      const replay = await oldReplay.context.request.get(webOrigin + '/account', { maxRedirects: 0 }); assert.equal(replay.status(), 303);
      assert.equal(replay.headers()['set-cookie'], undefined);
      assert.equal((await reference.context.request.get(referenceOrigin + '/private')).status(), 401); scope.controlsPreserved = true;
      scope.staleDenialPreservesFreshLogin = true;
    });
    await check('round5 actual signed receipt expiry rejects saved-cookie replay in both genuine clients', async () => {
      await shortWeb.context.addCookies([{ ...shortWebCookie, expires: -1 }]); await shortReference.context.addCookies([{ ...shortReferenceCookie, expires: -1 }]);
      const pkceBeforeExpiredRead = counts.pkce;
      const webExpired = await shortWeb.context.request.get(webOrigin + '/account', { maxRedirects: 0 });
      assert.equal(webExpired.status(), 200); assert.match(webExpired.headers()['cache-control'] ?? '', /private.*no-store/);
      const expiredPage = await webExpired.text(); privateAbsent(expiredPage);
      assert(expiredPage.includes('<h1>Sign in to continue</h1>'));
      assert(!expiredPage.includes('<h1>Your account</h1>'));
      assert(!expiredPage.includes(owner.id));
      assert(expiredPage.includes('href="/auth/login?returnTo=%2Faccount"'));
      assert.equal(webExpired.headers()['set-cookie'], undefined); assert.equal(counts.pkce, pkceBeforeExpiredRead);
      const referenceExpired = await shortReference.context.request.get(referenceOrigin + '/private'); assert.equal(referenceExpired.status(), 401); privateAbsent(await referenceExpired.text());
      scope.expiredReplayDenied = true;
    });

    await check('round5 older API absence preserves explicit bounded legacy while present malformed receipt refuses both genuine callbacks', async () => {
      const legacyWeb = await browserFor(actors.legacyWeb), legacyReference = await browserFor(actors.legacyReference);
      const legacyCookie = await loginWeb(legacyWeb); await loginReference(legacyReference);
      const { payload } = await jwtDecrypt(legacyCookie.value, signingKey);
      assert(!Object.hasOwn(payload, 'peerSession') && !Object.hasOwn(payload, 'receiptSession')); assert(typeof payload.accessToken === 'string');
      assert.equal((await legacyReference.context.request.get(referenceOrigin + '/private')).status(), 200); scope.absentLegacy = true;
      const malformedWeb = await browserFor(actors.malformedWeb), malformedReference = await browserFor(actors.malformedReference);
      await malformedWeb.page.goto(webOrigin + '/auth/login', { waitUntil: 'domcontentloaded' });
      await malformedWeb.page.waitForURL(url => url.origin === webOrigin && url.pathname === '/' && url.searchParams.has('error'));
      assert(!(await malformedWeb.context.cookies(webOrigin)).some(cookie => cookie.name === 'al-session'));
      const failed = await malformedReference.page.goto(referenceOrigin + '/login', { waitUntil: 'domcontentloaded' }); assert.equal(failed.status(), 502);
      assert.match(failed.headers()['cache-control'] ?? '', /no-store/);
      assert(!(await malformedReference.context.cookies(referenceOrigin)).some(cookie => ['ref-session', 'ref-pending'].includes(cookie.name)));
      privateAbsent(await malformedWeb.page.content()); privateAbsent(await malformedReference.page.content()); scope.malformedRefused = true;
    });
    await check('round5 signed-out invitation link survives genuine sealed Code PKCE return without accepting on GET or permitting arbitrary redirects', async () => {
      const inviter = randomUUID(), organization = randomUUID(), invitation = randomUUID();
      await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [inviter]);
      await pool.query("INSERT INTO organizations(id,name,created_by) VALUES($1,'Round five linked invitation',$2)", [organization, inviter]);
      // Acceptance requires the inviter's current authority, so the fixture inviter is the organization's owner.
      await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active')", [organization, inviter]);
      await pool.query("INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at) VALUES($1,$2,$3,$4,'member','pending',clock_timestamp()+interval '1 hour')", [invitation, organization, owner.id, inviter]);
      const invitee = await browserFor({ ...actors.webA, sid: 'private-round5-code-sid-' + randomUUID() }); secrets.add(invitee.actor.sid);
      const path = '/invitations/' + invitation;
      const signedOut = await invitee.page.goto(webOrigin + path, { waitUntil: 'domcontentloaded' }); assert.match(signedOut.headers()['cache-control'] ?? '', /no-store/);
      await invitee.page.getByRole('heading', { name: 'Sign in to view invitation', exact: true }).waitFor({ state: 'visible' });
      const signIn = invitee.page.getByRole('link', { name: 'Sign in', exact: true });
      const signInUrl = new URL(await signIn.getAttribute('href'), webOrigin); assert.equal(signInUrl.searchParams.get('returnTo'), path);
      const returned = invitee.page.waitForURL(webOrigin + path); await signIn.click(); await returned;
      await invitee.page.getByRole('heading', { name: 'Organization invitation', exact: true }).waitFor({ state: 'visible' });
      await invitee.page.getByRole('button', { name: 'Accept invitation', exact: true }).waitFor({ state: 'visible' });
      assert.equal((await pool.query('SELECT status FROM organization_invitations WHERE id=$1', [invitation])).rows[0].status, 'pending');
      for (const unsafe of ['https://unrelated.example.test/', '//unrelated.example.test/', '/account/action', path + '?accept=1']) {
        const refused = await invitee.context.request.get(webOrigin + '/auth/login?' + new URLSearchParams({ returnTo: unsafe }), { maxRedirects: 0 });
        assert.equal(refused.status(), 307); assert.equal(new URL(refused.headers().location, webOrigin).origin, webOrigin); assert.equal(new URL(refused.headers().location, webOrigin).searchParams.get('error'), 'login_failed');
      }
      privateAbsent(await invitee.page.content()); scope.genuineInvitationReturn = true;
      // Explicit shared logout must extract the genuine nested bearer, still
      // derive only its own signed SID at the API, and clear the local cookie.
      const logout = await invitee.context.request.post(webOrigin + '/auth/logout', { maxRedirects: 0, headers: { origin: webOrigin }, form: { scope: 'all' } });
      assert.equal(logout.status(), 303); assert.match(logout.headers()['cache-control'] ?? '', /no-store/);
      assert.equal(new URL(logout.headers().location, webOrigin).pathname, new URL(issuer).pathname + '/logout');
      assert(!(await invitee.context.cookies(webOrigin)).some(cookie => cookie.name === 'al-session'));
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [issuer, invitee.actor.sid])).rows[0].count, 1);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [issuer, actors.webB.sid])).rows[0].count, 0);
      scope.receiptEnvelopeSharedLogout = true;
    });
    assert.equal(runtimeErrors, 0, 'Genuine receipt runtime emitted an unexpected browser error'); scope.runtimeErrors = runtimeErrors;
    scope.pkceExchanges = counts.pkce; scope.actualStatusRequests = counts.status; return scope;
  } catch (error) {
    // Playwright's raw request errors can include Cookie headers. Retain only
    // categorical/numeric diagnostics; the caller already records the failed
    // check's fixed name. Never forward a raw URL/header/body or exception.
    const kind = ['AssertionError', 'TimeoutError', 'Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'].includes(error?.name) ? error.name : 'Error';
    const primitive = value => ['number', 'boolean'].includes(typeof value) ? value : undefined;
    const message = String(error?.message ?? '');
    const failureFlags = ['ERR_CONNECTION_REFUSED', 'ERR_TOO_MANY_REDIRECTS', 'ERR_CONNECTION_CLOSED', 'ERR_ABORTED',
      'ERR_HTTP_RESPONSE_CODE_FAILURE', 'ERR_EMPTY_RESPONSE', 'Timeout', 'cookie', 'navigation',
      'Cannot read properties', 'undefined', 'is not a function', 'page.content', 'context.cookies', 'page.goto'].filter(flag => message.includes(flag));
    const helperFrames = [...String(error?.stack ?? '').matchAll(/operator-round5-receipts-smoke\.mjs:(\d+):(\d+)/g)].slice(0, 5).map(match => ({ line: Number(match[1]), column: Number(match[2]) }));
    const routes = contexts.flatMap(context => context.pages()).map(page => {
      try { const url = new URL(page.url()); return { site: url.origin === webOrigin ? 'web' : url.origin === referenceOrigin ? 'reference' : url.origin === new URL(issuer).origin ? 'issuer' : 'other',
        route: ['/login', '/callback', '/account-choice', '/account', '/contexts', '/'].includes(url.pathname) ? url.pathname : url.pathname.endsWith('/auth') ? 'authorize' : 'other' }; }
      catch { return { site: 'other', route: 'unavailable' }; }
    });
    console.error('Round-five genuine receipt diagnostic ' + JSON.stringify({ kind, phase, lastDocumentStatus, failureFlags,
      actual: primitive(error?.actual), expected: primitive(error?.expected), counts, runtimeErrors, helperFrames, authorizationChecks, tokenChecks, routes,
      runtimeChildrenAlive: children.map(child => child.exitCode === null && !child.signalCode) }));
    throw new Error('Round-five genuine receipt acceptance failed (' + kind + ')');
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    for (const child of [...children].reverse()) await stop(child);
    for (const server of [...servers].reverse()) await close(server);
    await pool.end();
    if (createdSchema) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  }
}
