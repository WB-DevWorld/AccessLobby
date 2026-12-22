#!/usr/bin/env node
/** Production Next browser qualification with an explicitly synthetic local
 * issuer AND API. Real RS256/JWKS, Code+PKCE, nonce and encrypted cookies are
 * exercised; this does not qualify native Keycloak MFA or the real API gate. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(new URL('../..', import.meta.url).pathname);
const require = createRequire(resolve(root, 'apps/web/package.json'));
const { EncryptJWT, SignJWT, generateKeyPair, exportJWK, jwtVerify, jwtDecrypt } = await import(pathToFileURL(require.resolve('jose')).href);
const output = resolve(process.env.OPERATOR_STEP_UP_OUTPUT ?? resolve(root, 'artifacts/operator-step-up'));
const report = { contract: 'accesslobby.operator-step-up-browser.v1', productionNextRuntime: true,
  syntheticLoopbackIssuer: true, syntheticApi: true, nativeMfaQualified: false, actualApiGateQualified: false,
  liveChanges: false, startedAt: new Date().toISOString(), checks: [], passed: false };
const servers = [], contexts = [], privateValues = new Set(), codes = new Map(), receipts = new Map();
const sessionKey = randomBytes(32), person = randomUUID(), subject = 'private-step-up-subject-' + randomUUID(), sid = randomUUID();
privateValues.add(subject); privateValues.add(sid);
let browser, webChild, origin, issuer, apiOrigin, phase = 'setup', runtimeErrors = 0;
let issueMode = '1', role = true, apiMode = 'normal', methods = null, authorizations = 0, exchanges = 0, negotiated = 0, dataReads = 0;
let lastAuthorization, lastCallback;
const hash = value => createHash('sha256').update(value).digest('base64url');
function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); response.end(JSON.stringify(value));
}
async function listen(server) {
  servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening'); return `http://127.0.0.1:${server.address().port}`;
}
async function body(request) {
  let value = ''; for await (const chunk of request) { value += chunk; assert(Buffer.byteLength(value) <= 16384); } return value;
}
async function check(name, work) { phase = name; await work(); report.checks.push({ name, result: 'PASS' }); }
function noPrivate(value) {
  for (const secret of privateValues) assert(!value.includes(secret), 'Private authentication material reached rendered output');
}
async function context(options = {}) {
  const item = await browser.newContext({ serviceWorkers: 'block', ...options }); contexts.push(item);
  const page = await item.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', () => { runtimeErrors++; });
  return { context: item, page };
}
async function cookie(context) {
  const value = (await context.cookies(origin)).find(item => item.name === 'al-session'); assert(value?.httpOnly); return value;
}
async function decoded(context) {
  const value = await cookie(context); privateValues.add(value.value);
  const { payload } = await jwtDecrypt(value.value, sessionKey);
  assert.equal(payload.accessToken, undefined, 'Negotiated receipts must keep the rollback-safe envelope');
  assert.equal(payload.receiptSession?.contract, 'accesslobby.web-receipt-session.v0.1');
  assert.equal(payload.acr, undefined, 'The web must never mint an assurance claim');
  return payload.receiptSession;
}
async function ready(child) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null || child.signalCode) throw new Error('production_web_not_ready');
    try { if ((await fetch(origin, { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('production_web_readiness_deadline');
}

try {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: randomUUID(), use: 'sig', alg: 'RS256' };
  issuer = await listen(createServer(async (request, response) => {
    try {
      const url = new URL(request.url, issuer);
      if (url.pathname.endsWith('/.well-known/openid-configuration')) return json(response, 200, { issuer,
        authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks', end_session_endpoint: issuer + '/logout' });
      if (url.pathname.endsWith('/jwks')) return json(response, 200, { keys: [jwk] });
      // The person's own methods; unreadable (null) must keep the plain request.
      if (url.pathname.endsWith('/account/credentials') && methods) return json(response, 200, methods);
      if (url.pathname.endsWith('/authorize')) {
        assert.equal(url.searchParams.get('client_id'), 'accesslobby-web'); assert.equal(url.searchParams.get('response_type'), 'code');
        assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/callback'); assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        for (const key of ['state', 'nonce', 'code_challenge']) assert.match(url.searchParams.get(key), /^[A-Za-z0-9_-]{43}$/);
        lastAuthorization = new URL(url); authorizations++;
        const code = randomBytes(32).toString('base64url'); privateValues.add(code);
        codes.set(code, { nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge'), mode: issueMode });
        lastCallback = new URL(origin + '/auth/callback'); lastCallback.searchParams.set('state', url.searchParams.get('state'));
        if (issueMode === 'cancel') lastCallback.searchParams.set('error', 'access_denied'); else lastCallback.searchParams.set('code', code);
        const action = url.searchParams.get('kc_action');
        if (action) { methods = methods.map(item => item.type === 'webauthn' && action === 'webauthn-register' ? { ...item, userCredentialMetadatas: [{ credential: { id: randomUUID(), type: 'webauthn', createdDate: Date.now() } }] } : item);
          lastCallback.searchParams.set('kc_action', action); lastCallback.searchParams.set('kc_action_status', 'success'); }
        response.writeHead(302, { location: lastCallback.href, 'cache-control': 'no-store' }); response.end(); return;
      }
      if (url.pathname.endsWith('/token')) {
        assert.equal(request.method, 'POST'); const fields = new URLSearchParams(await body(request)), entry = codes.get(fields.get('code'));
        assert(entry); codes.delete(fields.get('code')); assert.equal(fields.get('client_id'), 'accesslobby-web');
        assert.equal(fields.get('grant_type'), 'authorization_code'); assert.equal(fields.get('redirect_uri'), origin + '/auth/callback');
        assert.equal(hash(fields.get('code_verifier')), entry.challenge); exchanges++;
        const now = Math.floor(Date.now() / 1000), assurance = entry.mode === 'missing' ? {} : { acr: entry.mode === 'numeric' ? 2 : entry.mode === '2' ? '2' : '1' };
        const idToken = await new SignJWT({ nonce: entry.mode === 'bad-nonce' ? 'wrong-nonce' : entry.nonce, sid, ...assurance })
          .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setSubject(subject).setAudience('accesslobby-web').setIssuedAt().setExpirationTime(now + 300).sign(privateKey);
        const accessToken = await new SignJWT({ azp: 'accesslobby-web', sid, ...assurance })
          .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setSubject(subject).setAudience('accesslobby-api').setIssuedAt().setExpirationTime(now + 300).sign(privateKey);
        privateValues.add(idToken); privateValues.add(accessToken);
        return json(response, 200, { id_token: idToken, access_token: accessToken, expires_in: 300 });
      }
      json(response, 404, {});
    } catch { json(response, 400, { error: 'owned_issuer_fixture_refused' }); }
  })) + '/realms/owned-step-up';
  apiOrigin = await listen(createServer(async (request, response) => {
    try {
      const url = new URL(request.url, apiOrigin);
      if (url.pathname === '/v1/peer-sessions/status') {
        assert.equal(request.method, 'POST'); assert.equal(request.headers['x-accesslobby-client-id'], 'accesslobby-web');
        const receipt = request.headers.authorization?.replace(/^PeerSession /, ''), entry = receipts.get(receipt);
        assert(entry); return json(response, 200, { contract: 'accesslobby.peer-session.v0.1', active: true, expiresAt: entry.expiresAt, checkAfterSeconds: 30 });
      }
      const token = request.headers.authorization?.replace(/^Bearer /, ''); assert(token);
      const { payload } = await jwtVerify(token, publicKey, { issuer, audience: 'accesslobby-api', algorithms: ['RS256'] });
      assert.equal(payload.azp, 'accesslobby-web'); assert.equal(payload.sub, subject);
      if (url.pathname === '/v1/me') {
        const identity = { contract: 'accesslobby.identity.v0.1', person: { id: person, status: 'active' }, requestId: randomUUID() };
        if (request.headers['x-accesslobby-session-receipt'] === '1') {
          negotiated++; const receipt = randomBytes(32).toString('base64url'), expiresAt = payload.exp;
          privateValues.add(receipt); receipts.set(receipt, { expiresAt });
          identity.peerSession = { contract: 'accesslobby.peer-session.v0.1', receipt, expiresAt, checkAfterSeconds: 30, offlineGraceSeconds: 90 };
        }
        return json(response, 200, identity);
      }
      if (url.pathname === '/v1/contexts') return json(response, 200, { person: { id: person }, contexts: [{ type: 'personal' }], invitations: [] });
      if (url.pathname === '/v1/applications/visible') return json(response, 200, { contract: 'accesslobby.applications.v0.1', applications: [] });
      if (url.pathname.startsWith('/v1/admin/')) {
        if (apiMode === 'unavailable') return json(response, 503, { error: 'identity_unavailable' });
        if (!role) return json(response, 403, { error: 'operator_access_denied' });
        if (payload.acr !== '2') return json(response, 403, { error: 'operator_step_up_required', requestId: randomUUID() });
        if (url.pathname === '/v1/admin/access') return json(response, 200, { contract: 'accesslobby.admin.v0.1', roles: ['support_reader'], capabilities: { read: true, reviewApplications: false } });
        if (url.pathname === '/v1/admin/people') {
          dataReads++; return json(response, 200, { contract: 'accesslobby.admin.v0.1', people: [{ id: person, status: 'active', createdAt: new Date().toISOString(), organizationCount: 0, applicationCount: 0 }], nextCursor: null });
        }
      }
      return json(response, 404, { error: 'not_found' });
    } catch { json(response, 401, { error: 'unauthorized' }); }
  }));
  const reserved = createServer(); const temporaryOrigin = await listen(reserved); await new Promise(done => reserved.close(done)); origin = temporaryOrigin;
  const standalone = resolve(root, 'apps/web/.next/standalone/apps/web');
  await cp(resolve(root, 'apps/web/public'), resolve(standalone, 'public'), { recursive: true });
  await cp(resolve(root, 'apps/web/.next/static'), resolve(standalone, '.next/static'), { recursive: true });
  webChild = spawn(process.execPath, [resolve(standalone, 'server.js')], { cwd: root, env: { ...process.env,
    NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: new URL(origin).port, WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin,
    OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: sessionKey.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false' },
  stdio: ['ignore', 'pipe', 'pipe'] });
  webChild.stdout.resume(); webChild.stderr.resume(); webChild.on('error', () => {}); await ready(webChild);
  browser = await chromium.launch({ headless: true, executablePath: process.env.AL_STEP_UP_CHROMIUM || undefined });
  const ordinary = await context(); let weakCookie;
  await check('signed-out console keeps its ordinary sign-in action', async () => {
    await ordinary.page.goto(origin + '/admin', { waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
    assert.equal(await ordinary.page.getByRole('link', { name: 'Verify access', exact: true }).count(), 0);
  });
  await check('ordinary login retains normal Code+PKCE callback and receipt envelope', async () => {
    await ordinary.page.goto(origin + '/auth/login', { waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Your account', exact: true }).waitFor();
    assert.equal(lastAuthorization.searchParams.has('acr_values'), false); assert.equal(lastAuthorization.searchParams.has('prompt'), false);
    const session = await decoded(ordinary.context); assert(session.peerSession); weakCookie = await cookie(ordinary.context);
    assert.equal((await jwtVerify(session.accessToken, publicKey)).payload.acr, '1'); noPrivate(await ordinary.page.content());
  });
  await check('weak operator sees one manual action preserving only its supported admin pathname', async () => {
    const before = authorizations, reads = dataReads;
    const response = await ordinary.page.goto(origin + '/admin/people?status=active&q=abcd', { waitUntil: 'networkidle' });
    assert.match(response.headers()['cache-control'], /no-store/); assert.equal(response.headers()['set-cookie'], undefined);
    await ordinary.page.getByRole('heading', { name: 'Verify operator access', exact: true }).waitFor();
    const action = ordinary.page.getByRole('link', { name: 'Verify access', exact: true }); assert.equal(await action.count(), 1);
    const href = new URL(await action.getAttribute('href'), origin); assert.equal(href.pathname, '/auth/login');
    assert.equal(href.searchParams.get('intent'), 'operator'); assert.equal(href.searchParams.get('returnTo'), '/admin/people');
    assert.equal(dataReads, reads); assert.equal(authorizations, before); assert.equal((await cookie(ordinary.context)).value, weakCookie.value);
    noPrivate(await ordinary.page.content());
  });
  await check('low or missing assurance completion remains denied without automatic authorization loops', async () => {
    for (const mode of ['1', 'missing', 'numeric']) {
      issueMode = mode; const before = authorizations;
      await ordinary.page.getByRole('link', { name: 'Verify access', exact: true }).click();
      await ordinary.page.waitForURL(origin + '/admin/people'); await ordinary.page.getByRole('heading', { name: 'Verify operator access', exact: true }).waitFor();
      await ordinary.page.waitForLoadState('networkidle'); assert.equal(authorizations, before + 1);
      assert.equal(lastAuthorization.searchParams.get('acr_values'), '2'); assert.equal(lastAuthorization.searchParams.has('returnTo'), false);
      assert.equal(await ordinary.page.getByRole('table').count(), 0); noPrivate(await ordinary.page.content());
    }
  });
  await check('issuer-signed string assurance plus current API approval enables the requested page', async () => {
    issueMode = '2'; await ordinary.page.getByRole('link', { name: 'Verify access', exact: true }).click();
    await ordinary.page.waitForURL(origin + '/admin/people'); await ordinary.page.getByRole('heading', { name: 'People', exact: true }).waitFor();
    assert.equal(await ordinary.page.getByRole('link', { name: 'Verify access', exact: true }).count(), 0);
    assert(await ordinary.page.locator('table').innerText().then(value => value.includes(person)));
    const session = await decoded(ordinary.context); assert.equal((await jwtVerify(session.accessToken, publicKey)).payload.acr, '2');
    noPrivate(await ordinary.page.content());
  });
  await check('nested verification return is server rendered with JavaScript disabled', async () => {
    const item = await context({ javaScriptEnabled: false }); await item.context.addCookies([weakCookie]);
    const path = `/admin/applications/${person}/readiness`;
    await item.page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await item.page.getByRole('heading', { name: 'Verify operator access', exact: true }).waitFor();
    const href = new URL(await item.page.getByRole('link', { name: 'Verify access', exact: true }).getAttribute('href'), origin);
    assert.equal(href.searchParams.get('returnTo'), path); noPrivate(await item.page.content());
  });
  await check('an operator without a second step chooses one, and a new security key returns to the same console page', async () => {
    methods = ['password', 'otp', 'webauthn', 'webauthn-passwordless', 'recovery-authn-codes'].map(type => ({ type, userCredentialMetadatas: [] }));
    issueMode = '1';
    for (const [name, viewport, colorScheme] of [['mobile-light', { width: 320, height: 720 }, 'light'], ['desktop-dark', { width: 1280, height: 900 }, 'dark']]) {
      const item = await context({ viewport, colorScheme }); await item.context.addCookies([weakCookie]);
      await item.page.goto(origin + '/admin/people', { waitUntil: 'networkidle' });
      await item.page.getByRole('heading', { name: 'Set up a second sign-in step', exact: true }).waitFor();
      assert.equal(await item.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scrolling');
      const links = await item.page.locator('.operator-setup-choices a').evaluateAll(all => all.map(link => ({ href: link.getAttribute('href'), height: link.getBoundingClientRect().height })));
      assert.deepEqual(links.map(link => link.href), ['/auth/login?intent=operator&returnTo=%2Fadmin%2Fpeople',
        '/auth/login?action=add-security-key&returnTo=%2Fadmin%2Fpeople', '/auth/login?action=add-passkey&returnTo=%2Fadmin%2Fpeople']);
      assert(links.every(link => link.height >= 44)); noPrivate(await item.page.content());
      await mkdir(output, { recursive: true }); await item.page.screenshot({ path: resolve(output, `first-second-step-${name}.png`), fullPage: true });
      if (name !== 'desktop-dark') continue;
      // Twice the text size still fits, and the choice works from the keyboard with a visible focus ring.
      await item.page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      assert.equal(await item.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '200% text fits');
      await item.page.evaluate(() => { document.documentElement.style.fontSize = ''; });
      const key = item.page.getByRole('link', { name: /^Security key/ });
      for (let tabs = 0; tabs < 12 && !await key.evaluate(link => link === document.activeElement); tabs++) await item.page.keyboard.press('Tab');
      assert.notEqual(await key.evaluate(link => getComputedStyle(link).outlineStyle), 'none', 'focus is visible');
      await item.page.keyboard.press('Enter');
      await item.page.waitForURL(origin + '/admin/people');
      await item.page.getByRole('heading', { name: 'Verify operator access', exact: true }).waitFor();
      assert.equal(lastAuthorization.searchParams.get('kc_action'), 'webauthn-register'); assert.equal(lastAuthorization.searchParams.has('acr_values'), false);
      await item.page.getByText('Confirm it is you with your security key.').waitFor();
      await item.page.screenshot({ path: resolve(output, `verify-with-own-methods-${name}.png`), fullPage: true });
      issueMode = '2'; await item.page.getByRole('link', { name: 'Verify access', exact: true }).click();
      await item.page.getByRole('heading', { name: 'People', exact: true }).waitFor();
    }
    methods = null;
  });
  await check('role denial and dependency failure never masquerade as a verification success', async () => {
    role = false; await ordinary.page.goto(origin + '/admin', { waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Operator access required', exact: true }).waitFor();
    assert.equal(await ordinary.page.getByRole('link', { name: 'Verify access', exact: true }).count(), 0);
    role = true; apiMode = 'unavailable'; await ordinary.page.reload({ waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Operator access could not be checked', exact: true }).waitFor();
    assert.equal(await ordinary.page.getByRole('link', { name: 'Verify access', exact: true }).count(), 0); apiMode = 'normal';
  });
  await check('callback revalidates even an authenticated encrypted flow return before exchanging a code', async () => {
    issueMode = '2'; const strongCookie = await cookie(ordinary.context);
    for (const unsafe of ['https://attacker.example/admin', '/admin/action']) {
      const login = await ordinary.context.request.get(origin + '/auth/login?intent=operator', { maxRedirects: 0 });
      assert.equal(login.status(), 307);
      const flow = (await ordinary.context.cookies(origin)).find(value => value.name === 'al-flow'); assert(flow?.httpOnly);
      const { payload } = await jwtDecrypt(flow.value, sessionKey);
      const changed = await new EncryptJWT({ ...payload, returnTo: unsafe }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setIssuedAt().setExpirationTime('300s').encrypt(sessionKey);
      privateValues.add(changed); await ordinary.context.addCookies([{ ...flow, value: changed }]);
      const before = exchanges; await ordinary.page.goto(login.headers().location, { waitUntil: 'networkidle' });
      await ordinary.page.getByRole('heading', { name: 'Sign-in could not be completed', exact: true }).waitFor();
      assert.equal(exchanges, before); assert.equal((await cookie(ordinary.context)).value, strongCookie.value);
    }
  });
  await check('failed or cancelled callback and arbitrary returns preserve bounded truthful behavior', async () => {
    const strongCookie = await cookie(ordinary.context), before = negotiated;
    issueMode = 'bad-nonce'; await ordinary.page.goto(origin + '/auth/login?intent=operator&returnTo=%2Fadmin', { waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Sign-in could not be completed', exact: true }).waitFor();
    assert.equal(negotiated, before); assert.equal((await cookie(ordinary.context)).value, strongCookie.value);
    issueMode = 'cancel'; await ordinary.page.goto(origin + '/auth/login?intent=operator', { waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Sign-in could not be completed', exact: true }).waitFor();
    assert.equal((await cookie(ordinary.context)).value, strongCookie.value);
    const count = authorizations;
    for (const returnTo of ['https://attacker.example/admin', '/admin/action', '/admin?next=secret', '//attacker.example']) {
      await ordinary.page.goto(origin + '/auth/login?' + new URLSearchParams({ intent: 'operator', returnTo }), { waitUntil: 'networkidle' });
      assert.equal(new URL(ordinary.page.url()).origin, origin); assert.equal(new URL(ordinary.page.url()).searchParams.get('error'), 'login_failed');
      assert.equal((await cookie(ordinary.context)).value, strongCookie.value);
    }
    assert.equal(authorizations, count);
  });
  await check('direct invitation return, switching people and closed registration remain supported', async () => {
    issueMode = '1'; await ordinary.page.goto(origin + '/auth/login?' + new URLSearchParams({ returnTo: `/invitations/${person}` }), { waitUntil: 'networkidle' });
    assert.equal(new URL(ordinary.page.url()).pathname, `/invitations/${person}`); assert.equal(lastAuthorization.searchParams.has('acr_values'), false);
    await ordinary.page.goto(origin + '/auth/login?intent=switch', { waitUntil: 'networkidle' });
    await ordinary.page.getByRole('heading', { name: 'Your account', exact: true }).waitFor();
    assert.equal(lastAuthorization.searchParams.get('prompt'), 'login'); assert.equal(lastAuthorization.searchParams.has('acr_values'), false);
    const count = authorizations; await ordinary.page.goto(origin + '/auth/login?intent=register', { waitUntil: 'networkidle' });
    assert.equal(new URL(ordinary.page.url()).searchParams.get('error'), 'registration_unavailable'); assert.equal(authorizations, count);
  });
  assert.equal(runtimeErrors, 0); report.counts = { authorizations, exchanges, negotiated, dataReads }; report.passed = true;
} catch (error) {
  report.failure = { phase, category: ['AssertionError', 'TimeoutError'].includes(error?.name) ? error.name : 'owned_fixture_failure',
    ...(typeof error?.actual === 'number' && typeof error?.expected === 'number' ? { actualCount: error.actual, expectedCount: error.expected } : {}) };
  report.counts = { authorizations, exchanges, negotiated, dataReads }; process.exitCode = 1;
} finally {
  let cleanupFailed = false;
  for (const item of contexts) await item.close().catch(() => { cleanupFailed = true; });
  await browser?.close().catch(() => { cleanupFailed = true; });
  if (webChild && webChild.exitCode === null && !webChild.signalCode) {
    const exited = once(webChild, 'exit').catch(() => {}); webChild.kill('SIGTERM');
    let timer; await Promise.race([exited, new Promise(done => { timer = setTimeout(() => { webChild.kill('SIGKILL'); done(); }, 5000); })]); clearTimeout(timer);
    if (webChild.exitCode === null && !webChild.signalCode) {
      await Promise.race([exited, new Promise(done => { timer = setTimeout(done, 2000); })]); clearTimeout(timer);
      if (webChild.exitCode === null && !webChild.signalCode) cleanupFailed = true;
    }
  }
  for (const server of servers) if (server.listening) {
    try { server.closeAllConnections(); await new Promise((done, reject) => server.close(error => error ? reject(error) : done())); }
    catch { cleanupFailed = true; }
  }
  codes.clear(); receipts.clear(); privateValues.clear();
  report.cleanup = cleanupFailed ? 'failed' : 'owned_process_browser_and_servers_closed';
  if (cleanupFailed) { report.passed = false; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString(); await mkdir(output, { recursive: true });
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.info(report.passed ? 'OPERATOR_STEP_UP_BROWSER_PASS' : `OPERATOR_STEP_UP_BROWSER_FAIL:${report.failure?.phase ?? 'cleanup'}`);
