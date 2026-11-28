import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { assertNativeActionRefusal, assertNativeCredentialRefusal, assertNativeLoginPage, assertNativeRegistrationClosed,
  assertNativeResetAcknowledgement, humanExpiryDelayMs, verifiedHumanActionDeadline } from './iam-human-native-assertions.mjs';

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
