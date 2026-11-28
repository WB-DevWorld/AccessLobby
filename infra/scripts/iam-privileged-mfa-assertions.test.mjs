import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { totpCode, assertNativeOtpChallenge, assertNativeOtpEnrollment, assertNativeOtpRefusal, nativeMfaToolFailureCode, nativeMfaToolDiagnostic, nativeMfaBrowserDiagnostic } from './iam-privileged-mfa-assertions.mjs';

test('native tool diagnostics allow only fixed refusal codes and never reflect private output', () => {
  const privateValue = 'private-token-reference-action-url-canary';
  assert.equal(nativeMfaToolFailureCode({ error: 'unsafe_protected_path', token: privateValue, path: privateValue }), 'unsafe_protected_path');
  assert.equal(nativeMfaToolFailureCode({ error: 'safe_browser_client_profile_required' }), 'safe_browser_client_profile_required');
  assert.equal(nativeMfaToolFailureCode({ error: 'managed_subflow_readback_required' }), 'managed_subflow_readback_required');
  assert.deepEqual(nativeMfaToolDiagnostic({ diagnostic: { stage: 'apply_add_authentication', httpStatus: 403, httpCategory: 'http_refused', url: privateValue, body: privateValue } }),
    { stage: 'apply_add_authentication', httpStatus: 403, httpCategory: 'http_refused' });
  for (const value of [undefined, null, [], privateValue, { error: privateValue }, { error: { toString: () => privateValue } },
    { contract: privateValue, reason: privateValue, target: privateValue }]) {
    const result = nativeMfaToolFailureCode(value);
    assert.equal(result, 'private_tool_refused'); assert(!result.includes(privateValue));
    assert.deepEqual(nativeMfaToolDiagnostic(value), { stage: 'unclassified', httpStatus: null, httpCategory: 'not_recorded' });
  }
  for (const httpStatus of [true, '403', 0, 99, 600, 403.5, NaN, Infinity]) assert.deepEqual(
    nativeMfaToolDiagnostic({ diagnostic: { stage: privateValue, httpStatus, httpCategory: privateValue } }),
    { stage: 'unclassified', httpStatus: null, httpCategory: 'not_recorded' });
});

test('RFC6238 vectors cover SHA1/256/512, large counters, and native raw secret versus Base32 display', () => {
  const keys = { HmacSHA1: '12345678901234567890', HmacSHA256: '12345678901234567890123456789012',
    HmacSHA512: '1234567890123456789012345678901234567890123456789012345678901234' };
  const vectors = [
    [59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'], [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'], [20000000000, '65353130', '77737706', '47863826'],
  ];
  for (const [seconds, ...codes] of vectors) for (const [index, algorithm] of Object.keys(keys).entries()) {
    assert.equal(totpCode(keys[algorithm], { nowMs: seconds * 1000, digits: 8, algorithm }), codes[index]);
  }
  const encoded = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totpCode(encoded, { encoding: 'base32', nowMs: 59000, digits: 8 }), '94287082');
  assert.equal(totpCode(encoded.toLowerCase().match(/.{1,4}/g).join(' '), { encoding: 'base32', nowMs: 59000 }), '287082');
  assert.equal(totpCode(keys.HmacSHA1, { nowMs: 59000 }), '287082');
});

test('invalid or ambiguous secrets and parameters fail without reflecting private input', () => {
  const privateInput = 'private-seed-canary-do-not-report';
  const good = '12345678901234567890';
  for (const [secret, options] of [
    [privateInput, {}], [undefined, {}], ['short', {}], ['A'.repeat(300), {}],
    ['A'.repeat(17), { encoding: 'base32' }], ['A'.repeat(25) + 'B', { encoding: 'base32' }],
    ['A'.repeat(26) + '=', { encoding: 'base32' }], [good, { encoding: 'unknown' }],
    [good, { nowMs: -1 }], [good, { nowMs: NaN }], [good, { nowMs: Infinity }],
    [good, { nowMs: Number.MAX_SAFE_INTEGER + 1 }], [good, { nowMs: 1.5 }],
    [good, { periodSeconds: 0 }], [good, { periodSeconds: 301 }], [good, { digits: 4 }], [good, { algorithm: 'md5' }],
    [good, null], [good, 59000], [good, []], [good, { period: 30 }],
  ]) {
    assert.throws(() => totpCode(secret, options), error => {
      assert(!error.message.includes(privateInput)); assert(!error.message.includes(good)); return true;
    });
  }
});

test('actual browser OTP guards require native visible actionable forms and reject generic/hidden/completed responses', async () => {
  const realm = '/realms/al-mfa-11111111-1111-4111-8111-111111111111';
  let status = 200, mime = 'text/html', html = '';
  const server = createServer((_request, response) => { response.writeHead(status, { 'content-type': mime }); response.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, issuer = origin + realm;
  const otp = (path = realm) => `<form id="kc-otp-login-form" method="post" action="${path}/login-actions/authenticate?session_code=fixture">
    <label for="otp">One-time code</label><input id="otp" name="otp" autocomplete="one-time-code"><input id="kc-login" type="submit" value="Sign in"></form>`;
  const setup = () => `<img id="kc-totp-secret-qr-code" alt="Authenticator code" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">
    <form id="kc-totp-settings-form" method="post" action="${realm}/login-actions/required-action?execution=CONFIGURE_TOTP">
      <label for="totp">One-time code</label><input id="totp" name="totp" autocomplete="one-time-code">
      <input id="totpSecret" name="totpSecret" type="hidden" value="12345678901234567890"><input id="saveTOTPBtn" type="submit" value="Continue"></form>`;
  const executablePath = process.env.AL_HUMAN_CHROMIUM || process.env.UI_BROWSER_EXECUTABLE;
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    const page = await browser.newPage(), visit = path => page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    const challenge = () => visit(realm + '/login-actions/authenticate');
    html = otp(); await assertNativeOtpChallenge(page, await challenge(), issuer);
    html = otp() + '<span id="input-error-otp-code">Invalid authenticator code.</span>';
    await assertNativeOtpRefusal(page, await challenge(), issuer);
    for (const failure of [
      { status: 500, html: otp() }, { status: 200, html: '<h1>Service unavailable</h1>' },
      { status: 200, html: otp().replace('id="otp"', 'id="otp" hidden') },
      { status: 200, html: otp().replace('id="kc-login"', 'id="kc-login" disabled') },
      { status: 200, html: otp().replace('method="post"', 'method="get"') },
      { status: 200, html: otp('/realms/foreign') },
      { status: 200, html: otp() + '<h1 hidden>Sign-in complete</h1>' },
      { status: 200, html: otp() + '<h1>MFA sign-in complete</h1>' },
      { status: 200, html: otp() + '<h1 hidden>MFA sign-in complete</h1>' },
      { status: 200, html: otp() + '<form id="kc-passwd-update-form"></form>' },
    ]) {
      status = failure.status; html = failure.html;
      await assert.rejects(assertNativeOtpChallenge(page, await challenge(), issuer));
    }
    status = 200; html = otp(); mime = 'application/json';
    await assert.rejects(assertNativeOtpChallenge(page, await challenge(), issuer));
    mime = 'text/html'; await assert.rejects(assertNativeOtpChallenge(page, await visit(realm + '/account'), issuer));
    await assert.rejects(assertNativeOtpChallenge(page, await challenge(), 'https://iam.example.test/realms/master'));
    html = otp('/realms/master');
    await assertNativeOtpChallenge(page, await visit('/realms/master/login-actions/authenticate'), origin + '/realms/master');

    html = setup(); const enrollment = () => visit(realm + '/login-actions/required-action');
    await assertNativeOtpEnrollment(page, await enrollment(), issuer);
    html = setup() + '<span id="input-error-otp-code">Invalid authenticator code.</span>';
    await assertNativeOtpRefusal(page, await enrollment(), issuer, { enrollment: true });
    for (const failure of [
      setup().replace('id="totp"', 'id="totp" hidden'), setup().replace('id="saveTOTPBtn"', 'id="saveTOTPBtn" disabled'),
      setup().replace('id="totpSecret"', 'id="different-secret"'), setup().replace('id="kc-totp-secret-qr-code"', 'id="no-setup-method"'),
      setup() + '<h1>MFA complete</h1>',
      setup() + '<h1>MFA sign-in complete</h1>', setup() + '<h1 hidden>MFA sign-in complete</h1>',
    ]) {
      html = failure; await assert.rejects(assertNativeOtpEnrollment(page, await enrollment(), issuer));
    }
    html = otp() + '<span id="input-error-otp-code" hidden>Invalid authenticator code.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await challenge(), issuer));
    html = otp() + '<span id="input-error-otp-code">Service temporarily unavailable.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await challenge(), issuer));
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});


test('native browser diagnostics emit only fixed statuses and booleans, never private page data', async () => {
  const realm = '/realms/al-mfa-11111111-1111-4111-8111-111111111111';
  const secret = 'private-otp-password-cookie-action-canary';
  let html = `<form><input id="username" value="${secret}"><input id="password" value="${secret}"><button id="kc-login">${secret}</button></form>`;
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `fixture=${secret}` }); response.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, issuer = origin + realm;
  const executablePath = process.env.AL_HUMAN_CHROMIUM || process.env.UI_BROWSER_EXECUTABLE;
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
    const page = await browser.newPage();
    let response = await page.goto(origin + realm + '/protocol/openid-connect/auth?state=' + secret);
    const first = await nativeMfaBrowserDiagnostic(page, response, issuer, origin);
    assert.equal(first.inspected, true); assert.equal(first.httpStatus, 200); assert.equal(first.issuerDocument, true);
    assert.equal(first.callbackDocument, false); assert.equal(first.usernameVisible, true); assert.equal(first.passwordVisible, true);
    assert.equal(first.loginVisible, true); assert.equal(first.enrollmentVisible, false);
    assert(!JSON.stringify(first).includes(secret)); assert(!JSON.stringify(first).includes(origin));
    assert(Object.entries(first).every(([key, value]) => key === 'httpStatus' ? value === 200 : typeof value === 'boolean'));
    html = '<h1>MFA sign-in complete</h1>';
    response = await page.goto(origin + '/callback?code=' + secret);
    const complete = await nativeMfaBrowserDiagnostic(page, response, issuer, origin);
    assert.equal(complete.callbackDocument, true); assert.equal(complete.issuerDocument, false); assert.equal(complete.completedHeadingVisible, true);
    html = '<form id="kc-totp-settings-form" hidden></form><form id="kc-otp-login-form"></form><span id="input-error-otp-code">' + secret + '</span>';
    response = await page.goto(origin + realm + '/login-actions/authenticate');
    const refused = await nativeMfaBrowserDiagnostic(page, response, issuer, origin);
    assert.equal(refused.enrollmentVisible, false); assert.equal(refused.otpChallengeVisible, false); // Empty zero-size fixture form is not visible.
    assert.equal(refused.nativeErrorVisible, true); assert(!JSON.stringify(refused).includes(secret));
    assert.deepEqual(await nativeMfaBrowserDiagnostic(page, response, 'https://foreign.invalid/realms/master', origin), { inspected: false });
    assert.deepEqual(await nativeMfaBrowserDiagnostic(page, response, issuer, origin + '/unexpected'), { inspected: false });
    await page.close(); assert.deepEqual(await nativeMfaBrowserDiagnostic(page, response, issuer, origin), { inspected: false });
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
