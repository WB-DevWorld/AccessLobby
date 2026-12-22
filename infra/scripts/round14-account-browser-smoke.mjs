#!/usr/bin/env node
/** Production Next account continuation and native filtering with owned loopback
 * OIDC/API fixtures. This is not native IAM, real API or host acceptance. */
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
const { EncryptJWT, SignJWT, generateKeyPair, exportJWK, jwtVerify } = await import(pathToFileURL(require.resolve('jose')).href);
const output = resolve(process.env.ROUND14_ACCOUNT_OUTPUT ?? resolve(root, 'artifacts/round14-account'));
const report = { contract: 'accesslobby.round14-account-browser.v1', productionNextRuntime: true,
  syntheticLoopbackIssuer: true, syntheticApi: true, nativeIamQualified: false, actualApiQualified: false,
  confirmedSubmissionInput: 'native-keyboard', confirmedPointerSubmissionQualified: false,
  liveChanges: false, startedAt: new Date().toISOString(), checks: [], passed: false };
const servers = [], contexts = [], codes = new Map(), receipts = new Map(), secrets = new Set();
const sessionKey = randomBytes(32), person = randomUUID(), subject = 'owned-account-' + randomUUID(), sid = randomUUID(), org = randomUUID();
secrets.add(subject); secrets.add(sid);
const now = Math.floor(Date.now() / 1000), expectedState = 'b'.repeat(64);
let rows = Array.from({ length: 32 }, (_, i) => ({ handle: randomUUID(), clientId: `inventory-app-${i}`,
  applicationName: `Inventory ${i}`, createdAt: new Date((now - 5) * 1000).toISOString(),
  expiresAt: new Date((now + 240) * 1000).toISOString(), receiptCount: 1, expectedState, currentBrowser: i < 28 }))
  .sort((a, b) => a.handle.localeCompare(b.handle));
let browser, webChild, origin, issuer, apiOrigin, phase = 'setup', exchanges = 0, authorizations = 0, runtimeErrors = 0;
let lastAuthorization, endedCommands = 0, readStatus = 200, refuseSilent = false, accountReads = 0;
const ownPasskey = randomUUID();
let pointerSubphase;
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
function noSecrets(text) { for (const secret of secrets) assert(!text.includes(secret), 'private_fixture_material_rendered'); }
async function pointerObservation(card) {
  return card.evaluate(root => {
    const input = root.querySelector('input[type="checkbox"]');
    const button = root.querySelector('button[type="submit"]');
    const rect = element => {
      const value = element.getBoundingClientRect();
      const x = value.x + value.width / 2, y = value.y + value.height / 2;
      return { x: value.x, y: value.y, width: value.width, height: value.height,
        focused: document.activeElement === element,
        hitStack: document.elementsFromPoint(x, y).slice(0, 4).map(hit => ({ tag: hit.tagName,
          target: hit === element || element.contains(hit), mobileNavigation: Boolean(hit.closest('.mobile-nav')) })) };
    };
    return { viewport: { width: innerWidth, height: innerHeight }, scroll: { x: scrollX, y: scrollY },
      documentReady: document.readyState, detailsOpen: root.querySelector('details')?.open,
      confirmation: { ...rect(input), checked: input.checked, required: input.required,
        valueMissing: input.validity.valueMissing, valid: input.validity.valid },
      submit: { ...rect(button), disabled: button.disabled } };
  });
}
function safeFailureDetail(error) {
  let text = String(error?.message ?? '');
  for (const secret of secrets) text = text.replaceAll(secret, '[redacted-fixture-material]');
  return text.slice(0, 2400);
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
      if (url.pathname.endsWith('/account/credentials')) {
        // The engine's own account API answers for the bearer's own subject only.
        const { payload } = await jwtVerify(request.headers.authorization?.replace(/^Bearer /, '') ?? '', publicKey, { issuer, audience: 'accesslobby-api' });
        assert.equal(payload.sub, subject); accountReads++;
        return json(response, 200, [
          { type: 'password', userCredentialMetadatas: [{ credential: { id: randomUUID(), type: 'password', createdDate: Date.now(), credentialData: '{"algorithm":"argon2"}' } }] },
          { type: 'otp', userCredentialMetadatas: [] }, { type: 'recovery-authn-codes', userCredentialMetadatas: [] },
          { type: 'webauthn-passwordless', userCredentialMetadatas: [{ credential: { id: ownPasskey, type: 'webauthn-passwordless', userLabel: 'Fixture laptop', createdDate: Date.now() } }] }]);
      }
      if (url.pathname.endsWith('/authorize')) {
        authorizations++; lastAuthorization = url;
        assert.equal(url.searchParams.get('client_id'), 'accesslobby-web'); assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/callback');
        if (url.searchParams.get('prompt') === 'none' && refuseSilent) {
          const refusal = new URL(origin + '/auth/callback'); refusal.searchParams.set('error', 'login_required'); refusal.searchParams.set('state', url.searchParams.get('state'));
          response.writeHead(302, { location: refusal.href, 'cache-control': 'no-store' }); response.end(); return;
        }
        const code = randomBytes(32).toString('base64url'); secrets.add(code);
        codes.set(code, { nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge') });
        const callback = new URL(origin + '/auth/callback'); callback.searchParams.set('code', code); callback.searchParams.set('state', url.searchParams.get('state'));
        // An engine application-initiated action reports its alias and result on the callback.
        if (url.searchParams.has('kc_action')) {
          callback.searchParams.set('kc_action', url.searchParams.get('kc_action').split(':')[0]); callback.searchParams.set('kc_action_status', 'success');
        }
        response.writeHead(302, { location: callback.href, 'cache-control': 'no-store' }); response.end(); return;
      }
      if (url.pathname.endsWith('/token')) {
        assert.equal(request.method, 'POST'); const fields = new URLSearchParams(await body(request)), entry = codes.get(fields.get('code'));
        assert(entry); codes.delete(fields.get('code')); assert.equal(hash(fields.get('code_verifier')), entry.challenge);
        assert.equal(fields.get('redirect_uri'), origin + '/auth/callback'); assert.equal(fields.get('client_id'), 'accesslobby-web'); exchanges++;
        const issuedAt = Math.floor(Date.now() / 1000), expiresAt = issuedAt + 300;
        const idToken = await new SignJWT({ nonce: entry.nonce, sid }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
          .setIssuer(issuer).setSubject(subject).setAudience('accesslobby-web').setIssuedAt(issuedAt).setExpirationTime(expiresAt).sign(privateKey);
        const accessToken = await new SignJWT({ azp: 'accesslobby-web', sid }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
          .setIssuer(issuer).setSubject(subject).setAudience('accesslobby-api').setIssuedAt(issuedAt).setExpirationTime(expiresAt).sign(privateKey);
        secrets.add(idToken); secrets.add(accessToken);
        return json(response, 200, { id_token: idToken, access_token: accessToken, expires_in: 300 });
      }
      json(response, 404, {});
    } catch { json(response, 400, { error: 'owned_issuer_refused' }); }
  })) + '/realms/round14-account';
  apiOrigin = await listen(createServer(async (request, response) => {
    try {
      const url = new URL(request.url, apiOrigin);
      if (url.pathname === '/v1/peer-sessions/status') {
        const receipt = request.headers.authorization?.replace(/^PeerSession /, ''); assert(receipts.has(receipt));
        return json(response, 200, { contract: 'accesslobby.peer-session.v0.1', active: true, expiresAt: receipts.get(receipt), checkAfterSeconds: 30 });
      }
      const token = request.headers.authorization?.replace(/^Bearer /, ''); assert(token);
      const { payload } = await jwtVerify(token, publicKey, { issuer, audience: 'accesslobby-api', algorithms: ['RS256'] });
      assert.equal(payload.sub, subject); assert.equal(payload.azp, 'accesslobby-web');
      if (url.pathname === '/v1/me') {
        const identity = { contract: 'accesslobby.identity.v0.1', person: { id: person, status: 'active' } };
        if (request.headers['x-accesslobby-session-receipt'] === '1') {
          const receipt = randomBytes(32).toString('base64url'); receipts.set(receipt, payload.exp); secrets.add(receipt);
          identity.peerSession = { contract: 'accesslobby.peer-session.v0.1', receipt, expiresAt: payload.exp, checkAfterSeconds: 30, offlineGraceSeconds: 90 };
        }
        return json(response, 200, identity);
      }
      if (url.pathname === '/v1/contexts') return json(response, 200, { person: { id: person },
        contexts: [{ type: 'personal' }, { type: 'organization', id: org, name: 'Owned browser fixture', role: 'member' }], invitations: [] });
      if (url.pathname === '/v1/admin/access') return json(response, 403, { error: 'operator_access_denied' });
      if (url.pathname === '/v1/applications/visible') return json(response, 200, { contract: 'accesslobby.applications.v0.1',
        applications: Array.from({ length: 8 }, (_, i) => ({ id: String(i), name: 'Listed app ' + i,
          admission: 'grant_required', admitted: i > 0, ...(i > 1 ? { launchUrl: 'https://app.example.test/' } : {}) })) });
      if (url.pathname === '/v1/account/security-events') return json(response, readStatus, { contract: 'accesslobby.account-security-events.v0.1',
        events: [{ id: org, action: 'app_session_ended', clientId: 'inventory-app', applicationName: 'Inventory history', occurredAt: new Date().toISOString(), receiptCount: 1 }], nextCursor: null });
      if (url.pathname === '/v1/account/sessions') {
        const q = url.searchParams.get('q')?.toLowerCase() ?? '', scope = url.searchParams.get('browser') ?? 'all', after = url.searchParams.get('after');
        let found = rows.filter(row => (row.applicationName.toLowerCase().includes(q) || row.clientId.includes(q)) && (scope === 'all' || row.currentBrowser));
        if (after && !found.some(row => row.handle === after)) return json(response, 400, { error: 'invalid_account_session_cursor' });
        if (after) found = found.filter(row => row.handle > after);
        const page = found.slice(0, 25);
        return json(response, readStatus, { contract: 'accesslobby.account-sessions.v0.1', sessions: page, nextCursor: found.length > 25 ? page.at(-1).handle : null });
      }
      const ending = /^\/v1\/account\/sessions\/([0-9a-f-]+)\/end$/.exec(url.pathname);
      if (ending && request.method === 'POST') {
        assert.deepEqual(JSON.parse(await body(request)), { expectedState }); assert(rows.some(row => row.handle === ending[1]));
        rows = rows.filter(row => row.handle !== ending[1]); endedCommands++;
        return json(response, 200, { contract: 'accesslobby.account-sessions.v0.1', handle: ending[1], ended: true, changed: true, receiptCount: 1 });
      }
      json(response, 404, {});
    } catch { json(response, 401, { error: 'owned_api_refused' }); }
  }));
  const reserved = createServer(); origin = await listen(reserved); await new Promise(done => reserved.close(done));
  const standalone = resolve(root, 'apps/web/.next/standalone/apps/web');
  await cp(resolve(root, 'apps/web/public'), resolve(standalone, 'public'), { recursive: true });
  await cp(resolve(root, 'apps/web/.next/static'), resolve(standalone, '.next/static'), { recursive: true });
  webChild = spawn(process.execPath, [resolve(standalone, 'server.js')], { cwd: root, env: { ...process.env,
    NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: new URL(origin).port, WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin,
    OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: sessionKey.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  webChild.stdout.resume(); webChild.stderr.resume(); webChild.on('error', () => {});
  for (let attempt = 0; ; attempt++) {
    if (attempt >= 150 || webChild.exitCode !== null || webChild.signalCode) throw new Error('production_web_not_ready');
    try { if ((await fetch(origin + '/manifest.webmanifest', { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.UI_BROWSER_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  report.browserVersion = browser.version();
  // Reduced motion: the page's smooth scrolling never settles for the driver when scripts are off.
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', javaScriptEnabled: false, viewport: { width: 390, height: 844 } }); contexts.push(context);
  await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', () => runtimeErrors++);
  const expiredSession = async () => {
    const expired = await new EncryptJWT({ accessToken: 'expired-owned-token' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuedAt(now - 600).setExpirationTime(now - 10).encrypt(sessionKey); secrets.add(expired);
    await context.addCookies([{ name: 'al-session', value: expired, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  };
  await check('expired account resumes exact history through real local Code+PKCE without JavaScript', async () => {
    // The issuer refuses the quiet renewal (no AccessLobby sign-in left): the page offers a deliberate sign-in.
    await expiredSession(); refuseSilent = true;
    const response = await page.goto(origin + '/security/history'); assert.match(response.headers()['cache-control'], /no-store/);
    await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/security/history'); assert.equal(new URL(page.url()).search, '');
    assert.equal(authorizations, 1); assert.equal(lastAuthorization.searchParams.get('prompt'), 'none'); assert.equal(exchanges, 0);
    assert.equal((await context.cookies(origin)).some(cookie => cookie.name === 'al-session'), false);
    assert.equal(await page.getByRole('link', { name: 'Sign in', exact: true }).getAttribute('href'), '/auth/login?returnTo=%2Fsecurity%2Fhistory');
    refuseSilent = false; await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Recorded session history', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/security/history'); assert.equal(exchanges, 1); assert.equal(authorizations, 2);
    assert.equal(lastAuthorization.searchParams.has('prompt'), false);
    assert.equal(lastAuthorization.searchParams.has('returnTo'), false); assert.equal(lastAuthorization.searchParams.has('acr_values'), false);
    noSecrets(await page.content());
    // A live AccessLobby sign-in renews an expired page quietly, back on the same page.
    await expiredSession();
    await page.goto(origin + '/security/history');
    await page.getByRole('heading', { name: 'Recorded session history', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/security/history'); assert.equal(exchanges, 2); assert.equal(authorizations, 3);
    assert.equal(lastAuthorization.searchParams.get('prompt'), 'none'); assert.equal(lastAuthorization.searchParams.has('returnTo'), false);
    noSecrets(await page.content());
  });
  await check('listed apps can be searched without JavaScript and describe the actual entry options', async () => {
    await page.goto(origin + '/apps');
    await page.getByText('You can’t enter yet. The team that runs this app decides who can.', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'How to get into Listed app 0', exact: true }).click();
    assert.equal(new URL(page.url()).hash, '#getting-in');
    await page.getByRole('heading', { name: 'Getting into an app that needs approval', exact: true }).waitFor();
    await page.goto(origin + '/apps');
    await page.getByText('Use the app’s usual sign-in page.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open Listed app 0', exact: true }).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Open Listed app 1', exact: true }).count(), 0);
    await page.getByLabel('Find an app', { exact: true }).fill('listed App 2');
    await page.getByRole('button', { name: 'Search apps', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get('q'), 'listed App 2');
    await page.getByRole('link', { name: 'Open Listed app 2', exact: true }).waitFor();
    assert.equal(await page.locator('ul.app-card-list > li').count(), 1);
    await page.getByRole('link', { name: 'Clear search', exact: true }).click();
    assert.equal(await page.locator('ul.app-card-list > li').count(), 8);
  });
  await check('partial reads offer recovery and an expired private read resumes its own page', async () => {
    for (const [path, title] of [['/security', 'Recorded sessions could not be checked'], ['/security/history', 'Session history could not be checked']]) {
      for (const status of [202, 206]) {
        readStatus = status;
        await page.goto(origin + path);
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        assert.equal(await page.getByText(/^Inventory /).count(), 0);
        assert.equal(await page.locator('form[action="/security/action"]').count(), 0);
      }
      readStatus = 401;
      await page.goto(origin + path);
      assert.equal(await page.getByRole('link', { name: 'Sign in', exact: true }).getAttribute('href'),
        '/auth/login?' + new URLSearchParams({ returnTo: path }));
    }
    readStatus = 200;
    assert.equal(endedCommands, 0);
  });
  await check('native app search and browser filter preserve their query across25-row pages', async () => {
    // The sign-in methods section now precedes this form; Playwright's scroll-into-view
    // cannot settle under the page's smooth scrolling, so this check opts into reduced motion.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(origin + '/security'); await page.getByLabel('Find an app', { exact: true }).fill('Inventory');
    await page.getByLabel('Browser scope', { exact: true }).selectOption('current'); await page.getByRole('button', { name: 'Find sessions', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get('q'), 'Inventory'); assert.equal(new URL(page.url()).searchParams.get('browser'), 'current');
    assert.equal(await page.locator('section[aria-label="Your recorded app sessions"] > .surface-card').count(), 25);
    await page.getByRole('link', { name: 'Next page', exact: true }).click();
    assert(new URL(page.url()).searchParams.has('after')); assert.equal(new URL(page.url()).searchParams.get('q'), 'Inventory');
    assert.equal(await page.locator('section[aria-label="Your recorded app sessions"] > .surface-card').count(), 3);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); noSecrets(await page.content());
  });
  await check('native keyboard confirmation ends one record and returns to first matching page without replay', async () => {
    const card = page.locator('section[aria-label="Your recorded app sessions"] > .surface-card').first();
    const confirmation = card.getByLabel('Confirm ending this recorded session', { exact: true });
    const submit = card.getByRole('button', { name: 'End recorded session', exact: true });
    await card.locator('summary').click();
    const appName = await card.getByRole('heading').innerText();
    const description = await confirmation.getAttribute('aria-describedby');
    assert(description);
    assert((await card.locator('#' + description).innerText()).includes(appName));
    await submit.click();
    assert.equal(endedCommands, 0);
    assert.deepEqual(await confirmation.evaluate(input => ({ missing: input.validity.valueMissing,
      focused: input.ownerDocument.activeElement === input })), { missing: true, focused: true });
    await confirmation.check();
    assert.equal(await confirmation.isChecked(), true);
    assert.equal(await confirmation.evaluate(input => input.validity.valid), true);
    // Exercise deliberate native keyboard submission after the required field
    // edit. Pointer actionability after native validation is recorded separately.
    await confirmation.press('Tab');
    assert.equal(await submit.evaluate(button => button.ownerDocument.activeElement === button), true);
    await submit.press('Enter');
    await page.getByRole('status').filter({ hasText: 'Recorded session ended.' }).waitFor();
    const url = new URL(page.url()); assert.equal(url.searchParams.has('after'), false); assert.equal(url.searchParams.get('q'), 'Inventory');
    assert.equal(url.searchParams.get('browser'), 'current'); assert.equal(endedCommands, 1);
    await page.reload(); assert.equal(endedCommands, 1); noSecrets(await page.content());
  });
  await check('native pointer confirmation completes without JavaScript and preserves the remaining session cards', async () => {
    const before = endedCommands;
    const card = page.locator('section[aria-label="Your recorded app sessions"] > .surface-card').first();
    const confirmation = card.getByLabel('Confirm ending this recorded session', { exact: true });
    const submit = card.getByRole('button', { name: 'End recorded session', exact: true });
    report.pointerObservations = [];
    try {
      pointerSubphase = 'open-native-details';
      await card.locator('summary').click();
      report.pointerObservations.push({ phase: pointerSubphase, ...await pointerObservation(card) });
      pointerSubphase = 'submit-without-confirmation';
      await submit.click();
      assert.equal(endedCommands, before, 'Pointer submission cannot bypass required native confirmation');
      assert.equal(await confirmation.evaluate(input => input.validity.valueMissing), true);
      report.pointerObservations.push({ phase: pointerSubphase, ...await pointerObservation(card) });
      pointerSubphase = 'check-native-confirmation';
      await confirmation.check();
      assert.equal(await confirmation.isChecked(), true);
      assert.equal(await confirmation.evaluate(input => input.validity.valid), true);
      report.pointerObservations.push({ phase: pointerSubphase, ...await pointerObservation(card) });
      pointerSubphase = 'submit-confirmed-pointer';
      await submit.click();
    } catch (error) {
      report.pointerFailure = { phase: pointerSubphase, detail: safeFailureDetail(error),
        observation: await pointerObservation(card).catch(() => ({ unavailable: true })) };
      throw error;
    }
    await page.getByRole('status').filter({ hasText: 'Recorded session ended.' }).waitFor();
    assert.equal(endedCommands, before + 1);
    assert.equal(await page.locator('section[aria-label="Your recorded app sessions"] > .surface-card').count(), 25);
    assert.equal(new URL(page.url()).searchParams.get('q'), 'Inventory');
    assert.equal(new URL(page.url()).searchParams.get('browser'), 'current');
    assert.equal(new URL(page.url()).searchParams.has('after'), false);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.reload(); assert.equal(endedCommands, before + 1); noSecrets(await page.content());
    report.confirmedSubmissionInput = 'native-keyboard-and-pointer';
    report.confirmedPointerSubmissionQualified = true;
  });
  await check('expired pagination returns to current matching sessions instead of retrying a stale anchor', async () => {
    const next = page.getByRole('link', { name: 'Next page', exact: true });
    const stale = new URL(await next.getAttribute('href'), origin).searchParams.get('after'); assert(stale);
    rows = rows.filter(row => row.handle !== stale);
    await next.click(); await page.getByRole('heading', { name: 'These results changed', exact: true }).waitFor();
    await page.getByRole('link', { name: 'First matching page', exact: true }).click();
    const url = new URL(page.url()); assert.equal(url.searchParams.has('after'), false);
    assert.equal(url.searchParams.get('q'), 'Inventory'); assert.equal(url.searchParams.get('browser'), 'current');
  });
  await check('filtered empty state and hostile continuation have precise safe outcomes', async () => {
    await page.getByLabel('Find an app', { exact: true }).fill('No matching owned app'); await page.getByRole('button', { name: 'Find sessions', exact: true }).click();
    await page.getByText('No recorded app sessions match these filters.', { exact: true }).waitFor();
    const before = authorizations;
    const refused = await context.request.get(origin + '/auth/login?returnTo=%2Fsecurity%2Faction', { maxRedirects: 0 });
    assert.equal(new URL(refused.headers().location, origin).searchParams.get('error'), 'login_failed');
    assert.equal(refused.headers()['set-cookie'], undefined); assert.equal(authorizations, before);
    await page.goto(origin + '/auth/login'); assert.equal(new URL(page.url()).pathname, '/contexts'); assert.equal(exchanges, 3);
    assert.equal(runtimeErrors, 0);
  });
  await check('optional sign-in methods show own status and start engine actions for this person only', async () => {
    await page.goto(origin + '/security');
    await page.getByRole('heading', { name: 'Sign-in methods', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Recorded app sessions', exact: true }).waitFor();
    assert(accountReads > 0);
    const section = page.locator('section.sign-in-methods');
    await section.getByText('Fixture laptop', { exact: true }).waitFor();
    assert.equal(await section.getByRole('link', { name: 'Remove Fixture laptop', exact: true }).getAttribute('href'),
      '/auth/login?' + new URLSearchParams({ action: 'remove', credential: ownPasskey }));
    assert.equal(await section.getByRole('link', { name: 'Add a passkey', exact: true }).getAttribute('href'), '/auth/login?action=add-passkey');
    assert.equal(await section.locator('a[href*="kc_action"], [style], script').count(), 0);
    const before = { authorizations, exchanges };
    const refused = await context.request.get(origin + '/auth/login?' + new URLSearchParams({ action: 'remove', credential: randomUUID() }), { maxRedirects: 0 });
    assert.equal(refused.headers().location, origin + '/security?notice=sign_in_method_unavailable');
    assert.equal(refused.headers()['set-cookie'], undefined); assert.equal(authorizations, before.authorizations);
    await section.getByRole('link', { name: 'Add authenticator app', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Two-step sign-in is on.' }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/security');
    assert.equal(lastAuthorization.searchParams.get('kc_action'), 'CONFIGURE_TOTP');
    assert.equal(lastAuthorization.searchParams.has('prompt'), false); assert.equal(lastAuthorization.searchParams.has('acr_values'), false);
    assert.deepEqual({ authorizations, exchanges }, { authorizations: before.authorizations + 1, exchanges: before.exchanges + 1 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    noSecrets(await page.content()); assert.equal(runtimeErrors, 0);
  });
  report.passed = true;
} catch (error) {
  const sourceLine = /round14-account-browser-smoke\.mjs:(\d+):\d+/.exec(error?.stack ?? '');
  report.failure = { phase, type: error?.name || 'Error', endedCommands,
    ...(sourceLine ? { sourceLine: Number(sourceLine[1]) } : {}) }; process.exitCode = 1;
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {}); webChild?.kill('SIGTERM');
  if (webChild && webChild.exitCode === null) await Promise.race([once(webChild, 'exit'), new Promise(done => setTimeout(done, 3000))]);
  if (webChild && webChild.exitCode === null) webChild.kill('SIGKILL');
  for (const server of servers) { server.closeAllConnections?.(); await new Promise(done => server.close(done)); }
  report.ownedCleanupPassed = servers.every(server => !server.listening) && (!webChild || webChild.exitCode !== null || webChild.signalCode !== null);
  if (!report.ownedCleanupPassed) { report.passed = false; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString(); report.runtimeErrors = runtimeErrors;
  await mkdir(output, { recursive: true }); await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}
