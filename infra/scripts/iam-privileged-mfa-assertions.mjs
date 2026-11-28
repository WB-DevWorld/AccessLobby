/** Disposable native-engine assertions only. Secrets/codes stay in memory;
 * fixed assertion messages never include a credential, action URL, or body.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

function secretBytes(secret, encoding) {
  assert(typeof secret === 'string' && secret.length >= 16 && secret.length <= 208, 'Expected a bounded fixture OTP secret');
  if (encoding === 'utf8') {
    // Keycloak26.7.4 #totpSecret is raw ASCII, not its Base32 manual/QR view.
    assert(/^[A-Za-z0-9]{16,128}$/.test(secret), 'Expected the raw native fixture OTP secret');
    return Buffer.from(secret, 'utf8');
  }
  assert(encoding === 'base32', 'Unsupported fixture OTP encoding');
  const text = secret.replaceAll(' ', '').toUpperCase();
  assert(/^[A-Z2-7]+={0,6}$/.test(text), 'Invalid fixture Base32 secret');
  const body = text.replace(/=+$/, ''), padding = text.length - body.length;
  assert([0, 2, 4, 5, 7].includes(body.length % 8) &&
    (padding === 0 || (text.length % 8 === 0 && padding === (8 - body.length % 8) % 8)), 'Invalid fixture Base32 padding');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', bytes = [];
  let bits = 0, value = 0;
  for (const character of body) {
    value = (value << 5) | alphabet.indexOf(character); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); value &= (1 << bits) - 1; }
  }
  assert(value === 0 && bytes.length >= 16 && bytes.length <= 128, 'Invalid fixture Base32 payload');
  return Buffer.from(bytes);
}

/** RFC6238. Return the code only to the caller filling the native fixture form. */
export function totpCode(secret, options = {}) {
  assert(options && typeof options === 'object' && !Array.isArray(options) &&
    Object.keys(options).every(key => ['nowMs', 'periodSeconds', 'digits', 'algorithm', 'encoding'].includes(key)), 'Invalid fixture OTP options');
  const { nowMs = Date.now(), periodSeconds = 30, digits = 6, algorithm = 'HmacSHA1', encoding = 'utf8' } = options;
  const algorithms = { HmacSHA1: 'sha1', HmacSHA256: 'sha256', HmacSHA512: 'sha512', SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };
  assert(Number.isSafeInteger(nowMs) && nowMs >= 0 && Number.isSafeInteger(periodSeconds) && periodSeconds >= 1 && periodSeconds <= 300 &&
    (digits === 6 || digits === 8) && Object.hasOwn(algorithms, algorithm), 'Invalid fixture OTP parameters');
  const key = secretBytes(secret, encoding), counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 1000 / periodSeconds)));
  const digest = createHmac(algorithms[algorithm], key).update(counter).digest();
  try {
    const offset = digest[digest.length - 1] & 15;
    return String((digest.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits)).padStart(digits, '0');
  } finally { key.fill(0); counter.fill(0); digest.fill(0); }
}

function fixtureIssuer(issuer) {
  const base = parseUrl(issuer);
  assert(base.protocol === 'http:' && base.hostname === '127.0.0.1' && Number(base.port) > 1024 && !base.username && !base.password &&
    !base.search && !base.hash && (base.pathname === '/realms/master' ||
      /^\/realms\/al-mfa-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(base.pathname)),
  'Expected the owned loopback MFA fixture issuer');
  return base;
}

function parseUrl(value, base) {
  try { return new URL(value, base); } catch { throw new Error('Invalid native MFA fixture URL'); }
}

function nativeDocument(page, response, issuer, paths) {
  assert(response && response.status() === 200, 'Expected a successful native MFA challenge document');
  assert(response.headers()['content-type']?.split(';')[0]?.trim().toLowerCase() === 'text/html', 'Expected native MFA HTML');
  const base = fixtureIssuer(issuer);
  for (const value of [page.url(), response.url()]) {
    const url = parseUrl(value);
    assert(url.origin === base.origin && !url.username && !url.password && !url.hash &&
      paths.some(path => url.pathname === base.pathname + path), 'MFA challenge left its expected issuer path');
  }
  return base;
}

async function noCompletion(page) {
  assert(await page.getByRole('heading', { name: 'Sign-in complete', exact: true, includeHidden: true }).count() === 0 &&
    await page.getByRole('heading', { name: 'MFA sign-in complete', exact: true, includeHidden: true }).count() === 0 &&
    await page.getByRole('heading', { name: 'MFA complete', exact: true, includeHidden: true }).count() === 0 &&
    await page.locator('#kc-passwd-update-form').count() === 0, 'MFA challenge unexpectedly exposed a completed or unrelated action');
}

async function nativeForm(page, selector, issuer, actionPaths) {
  const form = page.locator(selector), base = fixtureIssuer(issuer);
  assert(await form.count() === 1 && await form.isVisible(), 'Expected one visible native MFA form');
  assert((await form.getAttribute('method'))?.toLowerCase() === 'post', 'Expected a native MFA POST');
  const action = await form.getAttribute('action');
  assert(typeof action === 'string' && action.length > 0 && action.length <= 16384, 'Expected a bounded native MFA form action');
  const url = parseUrl(action, page.url());
  assert(url.origin === base.origin && !url.username && !url.password && !url.hash &&
    actionPaths.some(path => url.pathname === base.pathname + path), 'MFA form action left its issuer');
  return form;
}

/** A fresh challenge is proof of a blocked request, not proof of completed MFA. */
export async function assertNativeOtpChallenge(page, response, issuer) {
  const paths = ['/protocol/openid-connect/auth', '/login-actions/authenticate', '/login-actions/restart'];
  nativeDocument(page, response, issuer, paths);
  const form = await nativeForm(page, '#kc-otp-login-form', issuer, ['/login-actions/authenticate']);
  const input = form.locator('#otp'), submit = form.locator('#kc-login');
  assert(await input.count() === 1 && await input.isVisible() && await input.isEnabled() &&
    await input.getAttribute('name') === 'otp' && await input.getAttribute('autocomplete') === 'one-time-code', 'Expected a usable native OTP input');
  assert(await submit.count() === 1 && await submit.isVisible() && await submit.isEnabled(), 'Expected a usable native OTP submit');
  await noCompletion(page);
}

/** Presence of this form never counts as enrollment or authentication success. */
export async function assertNativeOtpEnrollment(page, response, issuer) {
  const paths = ['/protocol/openid-connect/auth', '/login-actions/authenticate', '/login-actions/required-action'];
  nativeDocument(page, response, issuer, paths);
  const form = await nativeForm(page, '#kc-totp-settings-form', issuer, ['/login-actions/required-action']);
  const input = form.locator('#totp'), submit = form.locator('#saveTOTPBtn'), secret = form.locator('#totpSecret');
  assert(await input.count() === 1 && await input.isVisible() && await input.isEnabled() &&
    await input.getAttribute('name') === 'totp' && await input.getAttribute('autocomplete') === 'one-time-code', 'Expected a usable native enrollment input');
  assert(await submit.count() === 1 && await submit.isVisible() && await submit.isEnabled(), 'Expected a usable native enrollment submit');
  assert(await secret.count() === 1 && await secret.getAttribute('type') === 'hidden' &&
    /^[A-Za-z0-9]{20}$/.test(await secret.inputValue()), 'Expected the native fixture enrollment secret');
  const qr = page.locator('#kc-totp-secret-qr-code'), manual = page.locator('#kc-totp-secret-key');
  assert((await qr.count() === 1 && await qr.isVisible()) || (await manual.count() === 1 && await manual.isVisible()),
    'Expected a visible native authenticator setup method');
  await noCompletion(page);
}

/** Missing OTP fields may yield an unchanged challenge without an error in
 * Keycloak26.7.4. Use assertNativeOtpChallenge plus the runner's no-callback
 * check for that case; this helper requires an explicit invalid-code refusal.
 */
export async function assertNativeOtpRefusal(page, response, issuer, { enrollment = false } = {}) {
  if (enrollment) await assertNativeOtpEnrollment(page, response, issuer);
  else await assertNativeOtpChallenge(page, response, issuer);
  const error = page.locator('#input-error-otp-code');
  assert(await error.count() === 1 && await error.isVisible(), 'Expected a visible native OTP refusal');
  const text = (await error.innerText()).trim();
  assert(['Invalid authenticator code.', 'Please specify authenticator code.'].includes(text), 'Expected the native OTP refusal reason');
}
