import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { totpCode, assertNativeOtpChallenge, assertNativeOtpEnrollment, assertNativeOtpRefusal, nativeMfaToolFailureCode, nativeMfaToolDiagnostic, nativeMfaBrowserDiagnostic, nativeMfaAssertionFailureCode, nativeOtpExecution, assertNativePasswordRefusal, nativeMfaJwtFailureCode, assertNativeMfaTokenBinding } from './iam-privileged-mfa-assertions.mjs';

test('native tool diagnostics allow only fixed refusal codes and never reflect private output', () => {
  const privateValue = 'private-token-reference-action-url-canary';
  assert.equal(nativeMfaToolFailureCode({ error: 'unsafe_protected_path', token: privateValue, path: privateValue }), 'unsafe_protected_path');
  assert.equal(nativeMfaToolFailureCode({ error: 'safe_browser_client_profile_required' }), 'safe_browser_client_profile_required');
  assert.equal(nativeMfaToolFailureCode({ error: 'managed_subflow_readback_required' }), 'managed_subflow_readback_required');
  for (const error of ['private_response_framing_invalid', 'private_response_truncated']) {
    assert.equal(nativeMfaToolFailureCode({ error, body: privateValue }), error);
    assert.deepEqual(nativeMfaToolDiagnostic({ diagnostic: { stage: 'recover', httpStatus: 200,
      httpCategory: 'response_framing', body: privateValue } }),
    { stage: 'recover', httpStatus: 200, httpCategory: 'response_framing' });
  }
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
  const otp = (path = realm) => `<form id="kc-otp-login-form" method="post" action="${path}/login-actions/authenticate?session_code=fixture&amp;execution=11111111-1111-4111-8111-111111111111">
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
    assert.equal(await nativeOtpExecution(page, issuer), '11111111-1111-4111-8111-111111111111');
    for (const invalid of ['foreign', '', '11111111-1111-4111-8111-111111111111&amp;execution=11111111-1111-4111-8111-111111111111']) {
      html = otp().replace('execution=11111111-1111-4111-8111-111111111111', 'execution=' + invalid);
      await challenge(); await assert.rejects(nativeOtpExecution(page, issuer));
    }
    html = otp();
    html = otp() + '<span id="input-error-otp">That code did not work. Enter the newest 6-digit code from your authenticator app.</span>';
    await assertNativeOtpRefusal(page, await challenge(), issuer);
    html = otp() + '<span id="input-error-otp-code">That code did not work. Enter the newest 6-digit code from your authenticator app.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await challenge(), issuer));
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

    // The stock master theme and the AccessLobby theme each have their own words; neither passes for the other.
    const master = origin + '/realms/master', masterChallenge = () => visit('/realms/master/login-actions/authenticate');
    html = otp('/realms/master') + '<span id="input-error-otp">Invalid authenticator code.</span>';
    await assertNativeOtpRefusal(page, await masterChallenge(), master);
    html = otp('/realms/master') + '<span id="input-error-otp">That code did not work. Enter the newest 6-digit code from your authenticator app.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await masterChallenge(), master));
    html = otp() + '<span id="input-error-otp">Invalid authenticator code.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await challenge(), issuer));

    html = setup(); const enrollment = () => visit(realm + '/login-actions/required-action');
    await assertNativeOtpEnrollment(page, await enrollment(), issuer);
    html = setup() + '<span id="input-error-otp-code">That code did not work. Enter the newest 6-digit code from your authenticator app.</span>';
    await assertNativeOtpRefusal(page, await enrollment(), issuer, { enrollment: true });
    for (const failure of [
      setup().replace('id="totp"', 'id="totp" hidden'), setup().replace('id="saveTOTPBtn"', 'id="saveTOTPBtn" disabled'),
      setup().replace('id="totpSecret"', 'id="different-secret"'), setup().replace('id="kc-totp-secret-qr-code"', 'id="no-setup-method"'),
      setup() + '<h1>MFA complete</h1>',
      setup() + '<h1>MFA sign-in complete</h1>', setup() + '<h1 hidden>MFA sign-in complete</h1>',
    ]) {
      html = failure; await assert.rejects(assertNativeOtpEnrollment(page, await enrollment(), issuer));
    }
    html = otp() + '<span id="input-error-otp" hidden>That code did not work. Enter the newest 6-digit code from your authenticator app.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await challenge(), issuer));
    html = otp() + '<span id="input-error-otp">Service temporarily unavailable.</span>';
    await assert.rejects(assertNativeOtpRefusal(page, await challenge(), issuer));
    const passwordRefusal = () => `<form id="kc-form-login" method="post" action="${realm}/login-actions/authenticate">
      <input id="username"><input id="password" type="password"><button id="kc-login">Sign in</button></form>
      <div id="input-error-username">The username, email or password is incorrect.</div>`;
    html = passwordRefusal(); await assertNativePasswordRefusal(page, await challenge(), issuer);
    for (const invalid of [passwordRefusal().replace('input-error-username', 'input-error'),
      passwordRefusal().replace('id="input-error-username"', 'id="input-error-username" hidden'),
      passwordRefusal().replace('id="password"', 'id="password" disabled'),
      passwordRefusal().replace('method="post"', 'method="get"'),
      passwordRefusal() + '<h1 hidden>MFA sign-in complete</h1>',
      passwordRefusal().replace('The username, email or password is incorrect.', 'Service unavailable')]) {
      html = invalid; await assert.rejects(assertNativePasswordRefusal(page, await challenge(), issuer));
    }
    html = passwordRefusal().replaceAll(realm, '/realms/master').replace('The username, email or password is incorrect.', 'Invalid username or password.');
    await assertNativePasswordRefusal(page, await visit('/realms/master/login-actions/authenticate'), origin + '/realms/master');
    html = passwordRefusal().replaceAll(realm, '/realms/master');
    await assert.rejects(assertNativePasswordRefusal(page, await visit('/realms/master/login-actions/authenticate'), origin + '/realms/master'));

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


test('native MFA assertion diagnostics return only reviewed refusal enums', () => {
  const reason = 'private-password-otp-url-token-canary';
  assert.equal(nativeMfaAssertionFailureCode(new assert.AssertionError({ message: 'Expected a visible native OTP refusal' })), 'native_otp_refusal_visibility');
  assert.equal(nativeMfaAssertionFailureCode(new assert.AssertionError({ message: 'Expected a usable native OTP input' })), 'native_otp_input');
  assert.equal(nativeMfaAssertionFailureCode(new assert.AssertionError({ message: 'Valid native factor did not advance authentication' })), 'native_valid_factor_not_accepted');
  for (const error of [undefined, null, {}, new Error(reason), new assert.AssertionError({ message: reason }),
    { name: 'Error', message: 'Expected a visible native OTP refusal' },
    { get name() { throw new Error(reason); } }, { name: 'AssertionError', get message() { throw new Error(reason); } }]) {
    const result = nativeMfaAssertionFailureCode(error); assert.equal(result, 'native_assertion_unclassified'); assert(!result.includes(reason));
  }
});


test('JWT diagnostic reason is a fixed reviewed enum and never reflects private claim/error strings', () => {
  const secret = 'private-token-issuer-claim-canary';
  assert.equal(nativeMfaJwtFailureCode({ code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: 'sub', reason: 'missing', message: secret }), 'native_jwt_missing_sub');
  assert.equal(nativeMfaJwtFailureCode({ code: 'ERR_JWT_EXPIRED', message: secret }), 'native_jwt_expired');
  for (const value of [undefined, null, {}, { code: secret, claim: secret }, { code: '__proto__' }, { code: 'toString' }, { code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: secret, reason: secret },
    { get code() { throw new Error(secret); } }]) {
    const result = nativeMfaJwtFailureCode(value); assert.equal(result, 'native_jwt_unclassified'); assert(!result.includes(secret));
  }
});

test('only the actual lightweight master console can use native whoami with signed ID/session authority', () => {
  const now = Math.floor(Date.now() / 1000), issuer = 'http://127.0.0.1:18081/realms/master';
  const actor = { realm: 'master', client: 'security-admin-console', user: 'owned-console-user' };
  const id = { iss: issuer, aud: actor.client, sub: actor.user, nonce: 'owned-original-nonce', sid: 'owned-signed-session',
    acr: '2', iat: now - 1, exp: now + 300 };
  const access = { iss: issuer, azp: actor.client, sid: id.sid, iat: now - 1, exp: now + 300 };
  const authority = { status: 200, userId: actor.user, realm: 'master', realm_access: { master: ['admin'] } };
  const original = { id, access, actor, issuer, nonce: id.nonce, consoleProfile: true, authority };
  const result = assertNativeMfaTokenBinding(original);
  assert.deepEqual(result, { assuranceSource: 'signed_id_and_native_console_whoami', nativeConsoleAuthorityVerified: true,
    nativeConsoleSignedSessionBound: true });
  for (const changed of [
    { id: { ...id, sub: 'foreign-user' } }, { id: { ...id, acr: '1' } }, { id: { ...id, nonce: 'foreign' } },
    { id: { ...id, aud: [actor.client, 'foreign'] } }, { id: { ...id, sid: undefined } },
    { access: { ...access, sid: 'foreign-session' } }, { access: { ...access, azp: 'other-client' } },
    { access: { ...access, sub: 'foreign-user' } }, { access: { ...access, acr: '1' } },
    { access: { ...access, exp: now } }, { actor: { ...actor, realm: 'other' } },
    { authority: { ...authority, status: 401 } }, { authority: { ...authority, userId: 'foreign-user' } },
    { authority: { ...authority, realm: 'other' } }, { authority: { ...authority, realm_access: { master: [] } } },
    { consoleProfile: false }, { priorSid: 'other-session', refresh: true },
  ]) assert.throws(() => assertNativeMfaTokenBinding({ ...original, ...changed }));
  const platformIssuer = 'http://127.0.0.1:18081/realms/al-mfa-11111111-1111-4111-8111-111111111111';
  const platformActor = { ...actor, realm: platformIssuer.split('/').at(-1), client: 'accesslobby-web' };
  const platform = { ...original, issuer: platformIssuer, actor: platformActor, consoleProfile: false,
    id: { ...id, iss: platformIssuer, aud: platformActor.client }, access: { ...access, iss: platformIssuer, azp: platformActor.client } };
  assert.throws(() => assertNativeMfaTokenBinding(platform));
  assert.equal(assertNativeMfaTokenBinding({ ...platform, access: { ...platform.access, sub: actor.user, acr: '2' } }).assuranceSource,
    'signed_access_token');
  assert.throws(() => assertNativeMfaTokenBinding({ ...platform, consoleProfile: true }));
  assert.throws(() => assertNativeMfaTokenBinding({ ...platform, access: { ...platform.access, sub: actor.user },
    id: { ...platform.id, nonce: undefined }, refresh: true, priorSid: id.sid }));
  assert.equal(assertNativeMfaTokenBinding({ ...original, refresh: true, priorSid: id.sid, id: { ...id, nonce: undefined } }).nativeConsoleAuthorityVerified, true);
});
