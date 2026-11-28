/** Actual previous/current web binary session and version-order rehearsal.
 * Isolated local PostgreSQL and disposable signed Code+PKCE issuer only.
 * Previous-release availability is not approval of its known security gaps. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { prepareRollbackArchive, rollbackSource } from './production-web-rollback-archive.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const requireApi = createRequire(resolve(root, 'apps/api/package.json'));
const { Pool } = requireApi('pg');
const { SignJWT, generateKeyPair, exportJWK, jwtDecrypt } = await import(pathToFileURL(requireApi.resolve('jose')).href);
const { migrationFiles } = await import(pathToFileURL(resolve(root, 'apps/api/dist/migration-files.js')).href);
const hash = value => createHash('sha256').update(value).digest('hex');
const candidateSource = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
const sourcePaths = ['infra/scripts/production-web-rollback.mjs', 'infra/scripts/production-web-rollback-archive.mjs',
  'apps/web/lib/session-receipt.ts', 'apps/web/lib/current-identity.ts', 'apps/web/app/auth/callback/route.ts', 'apps/api/src/main.ts'];
const sources = Object.fromEntries(sourcePaths.map(path => [path, hash(readFileSync(resolve(root, path)))]));
const candidateBinaryPaths = { api: 'apps/api/dist/main.js', webServer: 'apps/web/.next/standalone/apps/web/server.js',
  webAccount: 'apps/web/.next/standalone/apps/web/.next/server/app/account/page.js',
  webCallback: 'apps/web/.next/standalone/apps/web/.next/server/app/auth/callback/route.js' };
const candidateBinaries = Object.fromEntries(Object.entries(candidateBinaryPaths).map(([name, path]) => [name, hash(readFileSync(resolve(root, path)))]));

async function port() {
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const value = server.address().port; await new Promise(resolve => server.close(resolve)); return value;
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return { forced: false, elapsedMs: 0 };
  const started = performance.now();
  const exited = once(child, 'exit'); let timer;
  child.kill('SIGTERM');
  const graceful = await Promise.race([exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
  clearTimeout(timer);
  if (!graceful) {
    child.kill('SIGKILL');
    try { await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Owned process exit unconfirmed')), 2000); })]); }
    finally { clearTimeout(timer); }
  }
  return { forced: !graceful, elapsedMs: Math.round(performance.now() - started) };
}
async function ready(url, child) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null || child.signalCode) {
      console.error('Owned binary startup ' + JSON.stringify({ exitCode: child.exitCode,
        signal: ['SIGTERM', 'SIGKILL', 'SIGABRT', 'SIGSEGV'].includes(child.signalCode) ? child.signalCode : child.signalCode ? 'other' : null,
        flags: [...child.rollbackFailureFlags] }));
      throw new Error('Owned binary exited before readiness');
    }
    try { const response = await fetch(url, { signal: AbortSignal.timeout(1000) }); if (response.ok) return response; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Owned binary readiness timed out');
}

export async function runProductionWebRollback({ browser, check }) {
  assert(process.env.TEST_DATABASE_URL, 'Rollback requires isolated PostgreSQL');
  const database = new URL(process.env.TEST_DATABASE_URL);
  assert(['localhost', '127.0.0.1'].includes(database.hostname), 'Rollback database must be local');
  const schema = 'alwebrollback_' + randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: database.href, max: 1 });
  database.searchParams.set('options', '-c search_path=' + schema);
  const pool = new Pool({ connectionString: database.href, max: 5 });
  const children = [], servers = [], contexts = [], secrets = new Set();
  const codes = new Map(), iamSessions = new Map(), tokens = new Map(), tokenForwardCounts = new Map();
  const key = randomBytes(32), owner = { id: randomUUID(), subject: 'private-rollback-subject-' + randomUUID() };
  const actors = Object.fromEntries(['legacy', 'target', 'control', 'freshOld', 'unsupported', 'forward'].map(role => [role,
    { ...owner, role, sid: 'private-rollback-sid-' + randomUUID() }]));
  for (const actor of Object.values(actors)) { secrets.add(actor.subject); secrets.add(actor.sid); }
  const counters = { pkce: 0, negotiated: 0, plainMe: 0, status: 0 };
  const scope = { previousSource: rollbackSource, candidateSource, localOnly: true, syntheticIssuer: true, liveIam: 'NOT RUN', staging: 'NOT RUN',
    tokenLifetimeSeconds: 300, oldMigratorRun: false, downMigrationRun: false, newWebOldApiSupported: false,
    previousReleaseSecurityApproved: false, availabilityRehearsalOnly: true, candidateBinaries,
    candidateBuildProvidedByCaller: true, order: [], shutdowns: [] };
  let archive, createdSchema = false, apiChild, webChild, issuer, proxyOrigin, apiOrigin, webOrigin, privateKey, jwk, phase = 'setup';
  let webVersion, apiVersion, runtimeErrors = 0;
  function privateAbsent(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    assert(!/"(?:subject|sid|receipt|receipt_hash|accessToken|access_token|id_token|refresh_token)"\s*:/.test(text), 'Private field reached rollback output');
    for (const secret of secrets) assert(!text.includes(secret), 'Private rollback capability reached output');
  }
  function start(args, cwd, env) {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.rollbackFailureFlags = new Set();
    const observe = chunk => {
      const text = String(chunk);
      for (const flag of ['EADDRINUSE', 'MODULE_NOT_FOUND', 'ENOENT', 'Cannot find module', 'uncaughtException', 'EACCES', 'out of memory',
        'pthread_create', 'thread constructor failed', 'Failed to start server', 'lock file']) if (text.includes(flag)) child.rollbackFailureFlags.add(flag);
    };
    child.stdout.on('data', observe); child.stderr.on('data', observe); child.on('error', () => {}); children.push(child); return child;
  }
  async function ownedStop(child) {
    if (!child) return;
    const result = await stop(child);
    scope.shutdowns.push({ binary: child.rollbackBinary ?? 'unknown', version: child.rollbackVersion ?? 'unknown', ...result });
  }
  async function listen(server) {
    servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening'); return 'http://127.0.0.1:' + server.address().port;
  }
  function json(response, status, value) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value));
  }
  async function body(request) {
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; assert(size <= 16384, 'Owned request exceeded limit'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  }
  async function mint(actor, audience, claims = {}) {
    const token = await new SignJWT({ azp: 'accesslobby-web', sid: actor.sid, ...claims }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(issuer).setSubject(actor.subject).setAudience(audience).setIssuedAt().setExpirationTime('300s').sign(privateKey);
    secrets.add(token); tokens.set(token, actor); return token;
  }
  async function browserFor(actor) {
    const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
    const iam = randomBytes(24).toString('base64url'); secrets.add(iam); iamSessions.set(iam, actor);
    await context.addCookies([{ name: 'rollback-local-iam', value: iam, domain: new URL(issuer).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', () => { runtimeErrors++; });
    return { context, page, actor };
  }
  async function login(fixture, expectNegotiated) {
    phase = 'genuine-login-' + webVersion + '-' + apiVersion;
    await fixture.page.goto(webOrigin + '/auth/login', { waitUntil: 'domcontentloaded' });
    await fixture.page.waitForURL(url => url.origin === webOrigin && ['/account', '/contexts'].includes(url.pathname));
    await fixture.page.goto(webOrigin + '/account', { waitUntil: 'domcontentloaded' });
    await fixture.page.getByRole('heading', { name: 'Your account', exact: true }).waitFor({ state: 'visible' });
    const cookie = (await fixture.context.cookies(webOrigin)).find(item => item.name === 'al-session');
    assert(cookie?.httpOnly && cookie.sameSite === 'Lax'); secrets.add(cookie.value);
    const { payload } = await jwtDecrypt(cookie.value, key);
    if (expectNegotiated) {
      assert(!Object.hasOwn(payload, 'accessToken') && payload.receiptSession?.contract === 'accesslobby.web-receipt-session.v0.1');
      assert(payload.receiptSession.peerSession?.contract === 'accesslobby.peer-session.v0.1');
      secrets.add(payload.receiptSession.peerSession.receipt);
    } else {
      assert(typeof payload.accessToken === 'string' && !Object.hasOwn(payload, 'receiptSession'));
    }
    assert(payload.exp <= Math.floor(Date.now() / 1000) + 300, 'Binary swap must not lengthen token policy');
    privateAbsent(await fixture.page.content());
    return { cookie, payload, access: expectNegotiated ? payload.receiptSession.accessToken : payload.accessToken };
  }
  async function protectedAccount(session) {
    const response = await fetch(webOrigin + '/account', { redirect: 'manual', headers: { cookie: 'al-session=' + session.cookie.value } });
    const content = await response.text(); privateAbsent(content);
    assert.equal(response.status, 200); assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    assert.match(content, /Your account/); assert(content.includes(owner.id), 'Expected the durable fixture identity in protected account output');
    assert.equal(response.headers.get('set-cookie'), null); return content;
  }
  async function api(path, access, init = {}) {
    const response = await fetch(proxyOrigin + path, { ...init, headers: { authorization: 'Bearer ' + access,
      ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers }, signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, 200, 'Owned rollback API operation failed'); return response.json();
  }
  const currentStandalone = resolve(root, 'apps/web/.next/standalone/apps/web');
  async function useApi(version) {
    phase = 'start-api-' + version; await ownedStop(apiChild);
    apiVersion = version;
    apiChild = start([version === 'previous' ? archive.apiServer : resolve(root, 'apps/api/dist/main.js')], root, {
      DATABASE_URL: database.href, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web',
      PORT: new URL(apiOrigin).port, GIT_SHA: version === 'previous' ? rollbackSource : candidateSource,
    });
    apiChild.rollbackBinary = 'api'; apiChild.rollbackVersion = version;
    await ready(apiOrigin + '/health/ready', apiChild);
    const identity = await (await fetch(apiOrigin + '/health/live')).json();
    assert.equal(identity.version, version === 'previous' ? rollbackSource : candidateSource);
    scope.order.push({ web: webVersion ?? 'stopped', api: version });
  }
  async function useWeb(version) {
    phase = 'start-web-' + version;
    // Quiesce only this fixture's documents before replacing its process.
    // Cookies remain intact for exact saved-cookie replay across the swap.
    for (const context of contexts) for (const page of context.pages()) await page.goto('about:blank');
    await ownedStop(webChild); webVersion = version;
    webChild = start([version === 'previous' ? archive.webServer : resolve(currentStandalone, 'server.js')], root, {
      WEB_BASE_URL: webOrigin, API_INTERNAL_URL: proxyOrigin, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web',
      SESSION_SECRET: key.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1', PORT: new URL(webOrigin).port, NEXT_TELEMETRY_DISABLED: '1',
    });
    webChild.rollbackBinary = 'web'; webChild.rollbackVersion = version;
    await ready(webOrigin + '/manifest.webmanifest', webChild);
    scope.order.push({ web: version, api: apiVersion });
  }
  async function oldReaderDenial(session, browserFixture) {
    phase = 'actual-previous-reader-denial';
    const before = tokenForwardCounts.get(session.access) ?? 0;
    const response = await fetch(webOrigin + '/account', { redirect: 'manual', headers: { cookie: 'al-session=' + session.cookie.value } });
    const content = await response.text(); privateAbsent(content);
    assert.equal(response.status, 200, 'Previous reader uses an explicit signed-out document');
    assert.match(content, /Sign in to continue/); assert(!content.includes(owner.id), 'Previous reader exposed a private identity');
    assert.equal(response.headers.get('set-cookie'), null);
    const mutation = await fetch(webOrigin + '/security/action', { method: 'POST', redirect: 'manual',
      headers: { cookie: 'al-session=' + session.cookie.value, origin: webOrigin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ intent: 'end-recorded-session', handle: randomUUID(), expectedState: '0'.repeat(64), confirmEnd: 'yes' }) });
    assert.equal(mutation.status, 303); assert.equal(new URL(mutation.headers.get('location'), webOrigin).pathname, '/auth/login');
    assert.equal(tokenForwardCounts.get(session.access) ?? 0, before, 'Old reader forwarded the nested bearer instead of failing closed');
    await browserFixture.context.addCookies([session.cookie]);
    await browserFixture.page.goto(webOrigin + '/account', { waitUntil: 'domcontentloaded' });
    await browserFixture.page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor({ state: 'visible' });
    privateAbsent(await browserFixture.page.content());
  }
  async function durableSnapshot() {
    const queries = ['SELECT id,status,created_at FROM persons ORDER BY id', 'SELECT issuer,subject,person_id,created_at FROM iam_subject_links ORDER BY issuer,subject',
      'SELECT * FROM account_session_endings ORDER BY handle', 'SELECT * FROM account_security_events ORDER BY id',
      'SELECT version FROM schema_migrations ORDER BY version'];
    return Promise.all(queries.map(async query => JSON.stringify((await pool.query(query)).rows)));
  }

  try {
    await check('previous web and API binaries are built from the exact owned public Git archive without running old migrations', async () => {
      archive = await prepareRollbackArchive(root); scope.previousBinary = archive.evidence;
    });
    await admin.query('CREATE SCHEMA ' + schema); createdSchema = true;
    for (const file of migrationFiles) await pool.query(readFileSync(resolve(root, 'apps/api/migrations', file), 'utf8'));
    const pair = await generateKeyPair('RS256'); privateKey = pair.privateKey; jwk = { ...await exportJWK(pair.publicKey), kid: 'owned-web-rollback', alg: 'RS256', use: 'sig' };
    issuer = await listen(createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url, issuer);
        if (url.pathname.endsWith('/.well-known/openid-configuration')) return json(response, 200, { issuer, jwks_uri: issuer + '/certs', authorization_endpoint: issuer + '/auth', token_endpoint: issuer + '/token', end_session_endpoint: issuer + '/logout' });
        if (url.pathname.endsWith('/certs')) return json(response, 200, { keys: [jwk] });
        if (url.pathname.endsWith('/auth')) {
          const q = url.searchParams;
          const jar = Object.fromEntries((request.headers.cookie ?? '').split(';').map(value => value.trim().split('=', 2)));
          const actor = iamSessions.get(jar['rollback-local-iam']);
          assert(actor && q.get('client_id') === 'accesslobby-web' && q.get('redirect_uri') === webOrigin + '/auth/callback' &&
            q.get('response_type') === 'code' && q.get('code_challenge_method') === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') ?? '') && q.get('state') && q.get('nonce'));
          const code = randomBytes(24).toString('base64url'); secrets.add(code);
          codes.set(code, { actor, nonce: q.get('nonce'), challenge: q.get('code_challenge') });
          const destination = new URL(webOrigin + '/auth/callback'); destination.searchParams.set('code', code); destination.searchParams.set('state', q.get('state'));
          response.writeHead(303, { location: destination.href, 'cache-control': 'no-store' }); return response.end();
        }
        if (url.pathname.endsWith('/token')) {
          const q = new URLSearchParams((await body(request)).toString()), code = codes.get(q.get('code')); codes.delete(q.get('code'));
          assert(code && q.get('client_id') === 'accesslobby-web' && q.get('grant_type') === 'authorization_code' &&
            q.get('redirect_uri') === webOrigin + '/auth/callback' && hash(q.get('code_verifier') ?? '') &&
            createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url') === code.challenge);
          counters.pkce++;
          return json(response, 200, { access_token: await mint(code.actor, 'accesslobby-api'),
            id_token: await mint(code.actor, 'accesslobby-web', { nonce: code.nonce, email_verified: true }), token_type: 'Bearer', expires_in: 300 });
        }
        return json(response, 404, { error: 'owned_endpoint_only' });
      })().catch(() => { if (!response.headersSent) json(response, 400, { error: 'owned_issuer_request_rejected' }); else response.end(); });
    }));
    issuer += '/realms/accesslobby-first-party';
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [owner.id]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, owner.subject, owner.id]);
    apiOrigin = 'http://127.0.0.1:' + await port(); webOrigin = 'http://127.0.0.1:' + await port();
    proxyOrigin = await listen(createServer((request, response) => {
      void (async () => {
        const bytes = await body(request), headers = { ...request.headers }; delete headers.host; delete headers.connection; delete headers['content-length'];
        const bearer = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice('Bearer '.length) : undefined;
        if (bearer) tokenForwardCounts.set(bearer, (tokenForwardCounts.get(bearer) ?? 0) + 1);
        const upstream = await fetch(apiOrigin + request.url, { method: request.method, headers, ...(bytes.length ? { body: bytes } : {}), redirect: 'manual', signal: AbortSignal.timeout(6000) });
        const content = Buffer.from(await upstream.arrayBuffer());
        if (request.url === '/v1/me') {
          if (request.headers['x-accesslobby-session-receipt'] === '1') counters.negotiated++; else counters.plainMe++;
          if (upstream.ok) { const value = JSON.parse(content.toString()); if (value.peerSession) secrets.add(value.peerSession.receipt); }
        }
        if (request.url === '/v1/peer-sessions/status') counters.status++;
        const outgoing = Object.fromEntries(upstream.headers); delete outgoing['content-length']; delete outgoing['content-encoding'];
        response.writeHead(upstream.status, outgoing); response.end(content);
      })().catch(() => { if (!response.headersSent) json(response, 503, { error: 'owned_api_unavailable' }); else response.end(); });
    }));
    cpSync(resolve(root, 'apps/web/public'), resolve(currentStandalone, 'public'), { recursive: true });
    cpSync(resolve(root, 'apps/web/.next/static'), resolve(currentStandalone, '.next/static'), { recursive: true });
    await useApi('candidate'); await useWeb('previous');
    const legacyFixture = await browserFor(actors.legacy);
    let legacy, target, control, freshOld, dataBefore;
    const targetFixture = await browserFor(actors.target), controlFixture = await browserFor(actors.control);
    await check('API-first deployment preserves the actual old web legacy profile and durable identity', async () => {
      legacy = await login(legacyFixture, false); await protectedAccount(legacy);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM peer_session_receipts')).rows[0].count, 0);
      await useWeb('candidate'); await protectedAccount(legacy);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM peer_session_receipts')).rows[0].count, 0);
      scope.apiFirstLegacyProfile = true;
    });
    await check('genuine candidate nested receipt ending is enforced before rollback without mutating the saved cookie', async () => {
      target = await login(targetFixture, true); control = await login(controlFixture, true);
      const listing = await api('/v1/account/sessions', control.access);
      const anchor = await pool.query('SELECT console_handle FROM peer_session_receipts WHERE issuer=$1 AND sid=$2', [issuer, actors.target.sid]);
      const row = listing.sessions.find(item => item.handle === anchor.rows[0]?.console_handle); assert(row);
      const result = await api('/v1/account/sessions/' + row.handle + '/end', control.access,
        { method: 'POST', body: JSON.stringify({ expectedState: row.expectedState }) });
      assert.equal(result.ended, true); assert.equal(result.changed, true);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM peer_session_receipts WHERE issuer=$1 AND sid=$2', [issuer, actors.target.sid])).rows[0].count, 0);
      dataBefore = await durableSnapshot();
      await useWeb('candidate'); // Cold candidate process must check the actual ended receipt immediately.
      const denied = await fetch(webOrigin + '/account', { redirect: 'manual', headers: { cookie: 'al-session=' + target.cookie.value } });
      assert.equal(denied.status, 303); assert.equal(new URL(denied.headers.get('location'), webOrigin).searchParams.get('notice'), 'session_ended');
      assert.equal(denied.headers.get('set-cookie'), null); await protectedAccount(control);
      scope.candidateEndingObserved = true;
    });
    await check('actual previous web reader rejects ended and unended nested cookies on protected reads and mutations', async () => {
      await useWeb('previous'); await protectedAccount(legacy); // Same-key previous cookie remains a real positive control.
      await oldReaderDenial(target, targetFixture); await oldReaderDenial(control, controlFixture);
      assert.deepEqual(await durableSnapshot(), dataBefore, 'Binary rollback must preserve identity and recorded ending history');
      scope.actualPreviousReaderDeniedEndedCookie = scope.actualPreviousReaderDeniedNestedCookie = true;
    });
    const oldFixture = await browserFor(actors.freshOld);
    await check('fresh old-profile sign-in succeeds only through a new genuine flow and old web precedes old API rollback', async () => {
      freshOld = await login(oldFixture, false); await protectedAccount(freshOld);
      await useApi('previous'); await protectedAccount(freshOld);
      await oldReaderDenial(target, targetFixture);
      assert.deepEqual(await durableSnapshot(), dataBefore, 'Retained017 schema and ending history changed across old API startup');
      scope.webBeforeApiRollback = scope.freshOldProfileAuthentication = true;
    });
    const unsupported = await browserFor(actors.unsupported);
    await check('new web with old API is explicitly unsupported and fails closed for negotiated cookies and fresh login', async () => {
      await useWeb('candidate');
      const denied = await fetch(webOrigin + '/account', { redirect: 'manual', headers: { cookie: 'al-session=' + control.cookie.value } });
      assert.equal(denied.status, 303); assert.equal(denied.headers.get('set-cookie'), null);
      await unsupported.page.goto(webOrigin + '/auth/login', { waitUntil: 'domcontentloaded' });
      await unsupported.page.waitForURL(url => url.origin === webOrigin && url.pathname === '/' && url.searchParams.has('error'));
      assert(!(await unsupported.context.cookies(webOrigin)).some(item => item.name === 'al-session'));
      privateAbsent(await unsupported.page.content());
      scope.unsupportedFreshNegotiationFailedClosed = scope.unsupportedNegotiatedCookieDenied = true;
    });
    const forwardFixture = await browserFor(actors.forward);
    await check('API-first roll-forward permits fresh candidate authentication without reviving the ended cookie or losing audit data', async () => {
      await useApi('candidate');
      const forward = await login(forwardFixture, true); await protectedAccount(forward);
      const denied = await fetch(webOrigin + '/account', { redirect: 'manual', headers: { cookie: 'al-session=' + target.cookie.value } });
      assert.equal(denied.status, 303); assert.equal(denied.headers.get('set-cookie'), null);
      assert.deepEqual(await durableSnapshot(), dataBefore);
      const history = await api('/v1/account/security-events', forward.access); privateAbsent(history);
      assert.equal(history.events.length, 1);
      scope.dataAndHistoryPreserved = scope.apiFirstRollForward = true;
    });
    assert.equal(runtimeErrors, 0, 'Rollback browser emitted unexpected script errors');
    scope.pkceExchanges = counters.pkce; scope.realStatusRequests = counters.status; scope.runtimeErrors = runtimeErrors;
    scope.manifest = migrationFiles; scope.retainedMigrationCount = (await pool.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count;
    privateAbsent(scope); return scope;
  } catch (error) {
    const kind = ['AssertionError', 'Error', 'TimeoutError', 'TypeError'].includes(error?.name) ? error.name : 'Error';
    const primitive = value => ['number', 'boolean'].includes(typeof value) ? value : undefined;
    const frames = [...String(error?.stack ?? '').matchAll(/production-web-rollback(?:-archive)?\.mjs:(\d+):(\d+)/g)].slice(0, 4)
      .map(match => ({ line: Number(match[1]), column: Number(match[2]) }));
    console.error('Web rollback diagnostic ' + JSON.stringify({ kind, phase, actual: primitive(error?.actual), expected: primitive(error?.expected), counters, frames }));
    throw new Error('Owned web rollback rehearsal failed');
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    for (const child of [...children].reverse()) await ownedStop(child);
    assert(children.every(child => child.exitCode !== null || child.signalCode), 'Owned rollback process cleanup unconfirmed');
    for (const server of [...servers].reverse()) if (server.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await pool.end();
    if (createdSchema) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    assert.equal((await admin.query('SELECT count(*)::int AS count FROM pg_namespace WHERE nspname=$1', [schema])).rows[0].count, 0);
    await admin.end(); archive?.cleanup(); scope.ownedCleanupVerified = true;
    scope.quiescedFixtureGracefulShutdownObserved = scope.shutdowns.every(item => !item.forced);
  }
}

async function main() {
  const { chromium } = await import('playwright');
  const observedAt = new Date().toISOString(), started = performance.now(), checks = [];
  let browser, summary, result = 'FAIL';
  try {
    browser = await chromium.launch({ ...(process.env.UI_BROWSER_EXECUTABLE ? { executablePath: process.env.UI_BROWSER_EXECUTABLE,
      args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    summary = await runProductionWebRollback({ browser, check: async (name, work) => {
      const began = performance.now();
      try { await work(); checks.push({ name, result: 'PASS', elapsedMs: Math.round(performance.now() - began) }); console.log('PASS ' + name); }
      catch (error) { checks.push({ name, result: 'FAIL', elapsedMs: Math.round(performance.now() - began) }); throw error; }
    } });
    result = 'PASS';
  } catch { process.exitCode = 1; console.error('FAIL actual web binary rollback; categorical diagnostics above'); }
  finally {
    await browser?.close().catch(() => {});
    const sourceUnchanged = sourcePaths.every(path => hash(readFileSync(resolve(root, path))) === sources[path]);
    const candidateBinariesUnchanged = Object.entries(candidateBinaryPaths).every(([name, path]) => hash(readFileSync(resolve(root, path))) === candidateBinaries[name]);
    if (!sourceUnchanged || !candidateBinariesUnchanged) { result = 'FAIL'; process.exitCode = 1; }
    const report = { contract: 'accesslobby.production-web-rollback.v1', result, observedAt, completedAt: new Date().toISOString(),
      observedElapsedMs: Math.round(performance.now() - started), candidateSource, dirtyCandidate: true,
      sourceUnchanged, candidateBinariesUnchanged, sources, checks, summary };
    const directory = resolve(root, 'artifacts/production-web-rollback'); mkdirSync(directory, { recursive: true });
    const content = JSON.stringify(report, null, 2) + '\n';
    writeFileSync(resolve(directory, 'report-' + observedAt.replace(/[:.]/g, '-') + '.json'), content);
    writeFileSync(resolve(directory, 'report.json'), content);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
