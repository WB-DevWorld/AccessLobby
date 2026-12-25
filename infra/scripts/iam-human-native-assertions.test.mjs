import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { assertNativeActionRefusal, assertNativeCredentialRefusal, assertNativeLoginPage, assertNativeRegistrationClosed,
  assertNativeResetAcknowledgement, humanExpiryDelayMs, nativeResetSessionBinding, nativeValidatedHumanActionPayload, verifiedHumanActionDeadline } from './iam-human-native-assertions.mjs';

const realmPath = '/realms/al-human-11111111-1111-4111-8111-111111111111';
const errorHeading = '<h1>We could not complete that request</h1>';
const expiredText = 'This link has expired or was already used. Start sign-in again to request a new email.';
const invalidText = 'This link or request cannot be used. Return to the app and start sign-in again.';
const login = '<input id="username"><input id="password"><button id="kc-login">Sign in</button>';

test('actual browser assertions reject500, hidden reasons, wrong paths and generic error pages as recovery proof', async () => {
  let status = 400, html = errorHeading + '<p>' + expiredText + '</p>', mime = 'text/html';
  const server = createServer((request, response) => {
    if (request.url.endsWith('/redirect')) { response.writeHead(302, { location: realmPath + '/account' }); response.end(); return; }
    response.writeHead(status, { 'content-type': mime }); response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const issuer = `http://127.0.0.1:${server.address().port}${realmPath}`;
  const executablePath = process.env.AL_HUMAN_CHROMIUM || process.env.UI_BROWSER_EXECUTABLE;
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    const page = await browser.newPage();
    const visit = path => page.goto(issuer + path, { waitUntil: 'domcontentloaded' });
    await assertNativeActionRefusal(page, await visit('/login-actions/action-token?key=fixture'), issuer, 'expired');
    for (const failure of [
      { status: 500, html: errorHeading + '<p>' + expiredText + '</p>' },
      { status: 400, html: '<h1>Internal server error</h1>' },
      { status: 400, html: errorHeading + '<p hidden>' + expiredText + '</p>' },
      { status: 400, html: '<h1 hidden>We could not complete that request</h1><p>' + expiredText + '</p>' },
      { status: 400, html: errorHeading + '<p>' + invalidText + '</p>' },
      { status: 400, html: errorHeading + '<p>This step has expired or was already used. Start sign-in again.</p>' },
      { status: 400, html: errorHeading + '<p>' + expiredText + '</p><form id="kc-passwd-update-form" hidden></form>' },
      { status: 400, html: errorHeading + '<p>' + expiredText + '</p><h1>Sign-in complete</h1>' },
    ]) {
      status = failure.status; html = failure.html;
      await assert.rejects(assertNativeActionRefusal(page, await visit('/login-actions/action-token?key=fixture'), issuer, 'expired'));
    }
    status = 400; html = errorHeading + '<p>' + expiredText + '</p>';
    await assert.rejects(assertNativeActionRefusal(page, await visit('/account'), issuer, 'expired'));
    await assert.rejects(assertNativeActionRefusal(page, await visit('/redirect'), issuer, 'expired'));
    mime = 'application/json';
    await assert.rejects(assertNativeActionRefusal(page, await visit('/login-actions/action-token'), issuer, 'expired'));
    mime = 'text/html'; html = errorHeading + '<p>' + invalidText + '</p>';
    await assertNativeActionRefusal(page, await visit('/login-actions/action-token'), issuer, 'invalid');
    await assertNativeActionRefusal(page, await visit('/login-actions/action-token'), issuer, 'replayed');
    html = errorHeading + '<p>Account creation is not available right now.</p>';
    await assertNativeRegistrationClosed(page, await visit('/protocol/openid-connect/auth'), issuer);
    html = '<h1>Service unavailable</h1>';
    await assert.rejects(assertNativeRegistrationClosed(page, await visit('/protocol/openid-connect/auth'), issuer));
    status = 200; html = login;
    await assertNativeLoginPage(page, await visit('/protocol/openid-connect/auth'), issuer, { resetClosed: true });
    html += '<a href="reset">Forgot your password?</a>';
    await assert.rejects(assertNativeLoginPage(page, await visit('/protocol/openid-connect/auth'), issuer, { resetClosed: true }));
    html = login + '<p>The username, email or password is incorrect.</p>';
    await assertNativeCredentialRefusal(page, await visit('/login-actions/authenticate'), issuer);
    status = 500;
    await assert.rejects(assertNativeCredentialRefusal(page, await visit('/login-actions/authenticate'), issuer));
    status = 200; html = '<p>If this account can receive email, instructions will arrive shortly. Check your inbox and junk folder.</p>';
    await assertNativeResetAcknowledgement(page, await visit('/login-actions/reset-credentials'), issuer);
    status = 500;
    await assert.rejects(assertNativeResetAcknowledgement(page, await visit('/login-actions/reset-credentials'), issuer));
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});

test('original native reset binding uses the realm-path cookies and signed-cookie-independent SHA384 hash', async () => {
  const clientId = 'owned-client', tabId = 'owned-tab', rootSessionHash = createHash('sha384').update('owned-root').digest('base64');
  const signedCookie = Buffer.from('owned-root.signed-fixture-metadata').toString('base64url') + '.owned-route';
  let issuer, mode = 'normal';
  const server = createServer((request, response) => {
    const action = new URL(issuer + '/login-actions/reset-credentials');
    action.searchParams.set('client_id', mode === 'foreign-client' ? 'other-client' : clientId);
    action.searchParams.set('tab_id', tabId);
    if (mode === 'duplicate-client') action.searchParams.append('client_id', clientId);
    if (mode === 'duplicate-tab') action.searchParams.append('tab_id', tabId);
    if (mode === 'missing-tab') action.searchParams.delete('tab_id');
    if (mode === 'foreign-action') action.pathname = realmPath + '/login-actions/required-action';
    const cookiePath = mode === 'wrong-cookie-path' ? '/' : realmPath + '/';
    const cookies = [];
    if (mode !== 'missing-session') cookies.push(`AUTH_SESSION_ID=${signedCookie}; Path=${cookiePath}; HttpOnly; SameSite=Lax`);
    if (mode !== 'missing-hash') cookies.push(`KC_AUTH_SESSION_HASH=${mode === 'invalid-hash' ? 'not-a-session-hash' : rootSessionHash}; Path=${cookiePath}; SameSite=Lax`);
    response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': cookies });
    response.end(`<form id="kc-reset-password-form" method="post" action="${action}"><input id="username"></form>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${server.address().port}${realmPath}`;
  const executablePath = process.env.AL_HUMAN_CHROMIUM || process.env.UI_BROWSER_EXECUTABLE;
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    const page = await browser.newPage(), facts = [];
    const visit = () => page.goto(issuer + '/login-actions/reset-credentials', { waitUntil: 'domcontentloaded' });
    const response = await visit();
    assert.equal((await page.context().cookies(issuer)).length, 0, 'Issuer URL without slash must reproduce realm-cookie filtering');
    assert.equal((await page.context().cookies(page.url())).length, 2);
    assert.deepEqual(await nativeResetSessionBinding(page, response, issuer, clientId, value => facts.push(value)), { rootSessionHash, tabId });
    const required = ['authSessionCookiePresent', 'authSessionHashCookiePresent', 'authSessionHashIsSha384',
      'cookieRealmPathMatched', 'formClientMatched', 'formTabBounded'];
    assert(required.every(key => facts[0][key] === true));
    assert.equal(facts[0].authSessionCookieUrlApplicable, true);
    assert.equal(facts[0].authSessionCookieSecure, false);
    assert.equal(JSON.stringify(facts).includes(rootSessionHash), false);
    assert.equal(JSON.stringify(facts).includes(signedCookie), false);
    // Native26.7.4's loopback HTTP fixture stores Secure cookies. Playwright
    // 1.66 counts 127.0.0.1 as a secure place for them, as Chromium does; older
    // releases, and any other HTTP host, leave them out of the URL query. The
    // binding must hold either way, because this context owns the exact
    // engine-issued domain/path cookies.
    const original = await page.context().cookies();
    await page.context().clearCookies();
    await page.context().addCookies(original.map(cookie => ({ ...cookie, name: '__Secure-' + cookie.name, secure: true })));
    assert.equal((await page.context().cookies(page.url())).length, 2);
    const context = page.context(), readCookies = context.cookies.bind(context);
    for (const applicable of [true, false]) {
      if (!applicable) context.cookies = async urls => urls ? [] : readCookies();
      const secureFacts = [];
      try {
        assert.deepEqual(await nativeResetSessionBinding(page, response, issuer, clientId, value => secureFacts.push(value)), { rootSessionHash, tabId });
      } finally { delete context.cookies; }
      assert(required.every(key => secureFacts[0][key] === true));
      assert.equal(secureFacts[0].authSessionCookieUrlApplicable, applicable);
      assert.equal(secureFacts[0].authSessionHashCookieUrlApplicable, applicable);
      assert.equal(secureFacts[0].authSessionCookieSecure, true);
      assert.equal(secureFacts[0].authSessionHashCookieSecure, true);
    }
    const hashCookie = (await page.context().cookies()).find(cookie => cookie.name === '__Secure-KC_AUTH_SESSION_HASH');
    const quotedFacts = [];
    await page.context().addCookies([{ ...hashCookie, value: '"' + rootSessionHash + '"' }]);
    assert.deepEqual(await nativeResetSessionBinding(page, response, issuer, clientId, value => quotedFacts.push(value)), { rootSessionHash, tabId });
    assert.equal(quotedFacts[0].authSessionHashQuoted, true);
    for (const value of ['"' + rootSessionHash, rootSessionHash + '"', '""' + rootSessionHash + '""',
      '"' + rootSessionHash + ' "', '%22' + rootSessionHash + '%22', rootSessionHash.slice(1)]) {
      await page.context().addCookies([{ ...hashCookie, value }]);
      await assert.rejects(nativeResetSessionBinding(page, response, issuer, clientId));
    }
    for (mode of ['foreign-client', 'duplicate-client', 'duplicate-tab', 'missing-tab', 'missing-session', 'missing-hash', 'invalid-hash', 'wrong-cookie-path', 'foreign-action']) {
      await page.context().clearCookies();
      await assert.rejects(nativeResetSessionBinding(page, await visit(), issuer, clientId));
    }
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});

test('native HS512 deadline metadata requires exact-link engine acceptance, owned bindings and no password mutation', async () => {
  const require = createRequire(import.meta.url);
  const { SignJWT, jwtVerify } = await import(pathToFileURL(require.resolve('jose', { paths: [new URL('../../apps/web/', import.meta.url).pathname] })).href);
  const rootSessionId = 'owned-root', key = randomBytes(64), binding = { userId: 'owned-user', clientId: 'owned-client',
    rootSessionHash: createHash('sha384').update(rootSessionId).digest('base64'), tabId: 'owned-tab', clientUuid: 'owned-client-uuid' };
  let issuer, mode = 'normal', accepted = 0, mutations = 0;
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'GET') { mutations++; throw new Error('No native password submission is permitted'); }
      const url = new URL(request.url, issuer), token = url.searchParams.get('key');
      await jwtVerify(token, key, { issuer, audience: issuer, algorithms: ['HS512'] }); accepted++;
      const action = issuer + '/login-actions/required-action?execution=' + (mode === 'other-action' ? 'CONFIGURE_TOTP' : 'UPDATE_PASSWORD');
      const html = `<form id="kc-passwd-update-form" method="post" action="${action}"><input id="password-new" name="password-new"><input id="password-confirm" name="password-confirm"><button id="kc-submit" type="submit">Continue</button></form>`;
      response.writeHead(mode === 'server-error' ? 500 : 200, { 'content-type': 'text/html' }); response.end(html);
    } catch { response.writeHead(400, { 'content-type': 'text/html' }); response.end(errorHeading + '<p>' + expiredText + '</p>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${server.address().port}${realmPath}`;
  const sign = (expires = Math.floor(Date.now() / 1000) + 3) => new SignJWT({ typ: 'reset-credentials', azp: binding.clientId,
    asid: `${rootSessionId}.${binding.tabId}.${binding.clientUuid}` }).setSubject(binding.userId).setIssuer(issuer).setAudience(issuer)
    .setJti(randomBytes(12).toString('hex')).setIssuedAt().setExpirationTime(expires).setProtectedHeader({ alg: 'HS512', typ: 'JWT' }).sign(key);
  const link = token => issuer + '/login-actions/action-token?key=' + token;
  const executablePath = process.env.AL_HUMAN_CHROMIUM || process.env.UI_BROWSER_EXECUTABLE;
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    const page = await browser.newPage();
    const valid = await sign(), exact = link(valid), response = await page.goto(exact, { waitUntil: 'domcontentloaded' });
    const authority = await nativeValidatedHumanActionPayload(page, response, exact, issuer, binding);
    assert.equal(await verifiedHumanActionDeadline(exact, issuer, async () => authority), authority.payload.exp);
    assert.equal(accepted, 1); assert.equal(mutations, 0);
    for (const changed of [{ userId: 'foreign-user' }, { clientId: 'foreign-client' },
      { rootSessionHash: createHash('sha384').update('foreign-root').digest('base64') }, { rootSessionHash: rootSessionId },
      { tabId: 'foreign-tab' }, { clientUuid: 'foreign-uuid' }]) {
      await assert.rejects(nativeValidatedHumanActionPayload(page, response, exact, issuer, { ...binding, ...changed }));
    }
    const another = link(await sign());
    assert.notEqual(another, exact); await assert.rejects(nativeValidatedHumanActionPayload(page, response, another, issuer, binding));
    for (const bad of ['other-action', 'server-error']) {
      mode = bad; const target = link(await sign()), reply = await page.goto(target, { waitUntil: 'domcontentloaded' });
      await assert.rejects(nativeValidatedHumanActionPayload(page, reply, target, issuer, binding));
    }
    mode = 'normal';
    const changed = (await sign()).split('.'); changed[1] = Buffer.from(JSON.stringify({ iss: issuer, typ: 'reset-credentials', exp: Math.floor(Date.now() / 1000) + 3 })).toString('base64url');
    for (const rejected of [changed.join('.'), await sign(Math.floor(Date.now() / 1000) - 10)]) {
      const target = link(rejected), reply = await page.goto(target, { waitUntil: 'domcontentloaded' });
      assert.equal(reply.status(), 400); await assert.rejects(nativeValidatedHumanActionPayload(page, reply, target, issuer, binding));
    }
    assert.equal(mutations, 0);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});

test('expiry predicates require a genuinely verified native action and never accept tampered claims as clock evidence', async () => {
  const require = createRequire(import.meta.url);
  const { SignJWT, generateKeyPair, jwtVerify } = await import(pathToFileURL(require.resolve('jose', { paths: [new URL('../../apps/web/', import.meta.url).pathname] })).href);
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const issuer = 'http://127.0.0.1:18080' + realmPath, current = Math.floor(Date.now() / 1000), deadline = current + 3;
  const token = await new SignJWT({ typ: 'reset-credentials' }).setIssuer(issuer).setExpirationTime(deadline)
    .setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
  const link = value => issuer + '/login-actions/action-token?key=' + value;
  const verify = value => jwtVerify(value, publicKey, { issuer, algorithms: ['RS256'] });
  assert.equal(await verifiedHumanActionDeadline(link(token), issuer, verify), deadline);
  // Change signed metadata without signing it, even if the new deadline looks valid.
  const tampered = token.split('.'); tampered[1] = Buffer.from(JSON.stringify({ iss: issuer, typ: 'reset-credentials', exp: deadline + 1 })).toString('base64url');
  await assert.rejects(verifiedHumanActionDeadline(link(tampered.join('.')), issuer, verify));
  const long = await new SignJWT({ typ: 'reset-credentials' }).setIssuer(issuer).setExpirationTime(current + 300).setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
  await assert.rejects(verifiedHumanActionDeadline(link(long), issuer, verify));
  const wrong = await new SignJWT({ typ: 'execute-actions' }).setIssuer(issuer).setExpirationTime(deadline).setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
  await assert.rejects(verifiedHumanActionDeadline(link(wrong), issuer, verify));
  const old = await new SignJWT({ typ: 'reset-credentials' }).setIssuer(issuer).setExpirationTime(current - 10).setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
  await assert.rejects(verifiedHumanActionDeadline(link(old), issuer, verify));
  await assert.rejects(verifiedHumanActionDeadline(link(token), issuer + '-foreign', verify));
  assert.equal(humanExpiryDelayMs(deadline, deadline * 1000 - 2000), 3100);
  assert.throws(() => humanExpiryDelayMs(current + 300, current * 1000));
});
