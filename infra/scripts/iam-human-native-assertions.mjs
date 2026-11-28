/** Assertions for the disposable native engine only. Never return/log an action
 * URL, signed token, subject, or password. Native engine evidence is separate
 * from the assertion unit fixture and from any deployed recovery channel. */
import assert from 'node:assert/strict';

const heading = 'We could not complete that request';
const expired = [
  'This link has expired. Start sign-in again to request a new email.',
  'This link has expired or was already used. Start sign-in again to request a new email.',
];
const invalid = [
  'This link or request cannot be used. Return to the app and start sign-in again.',
  'Password reset is not available right now.',
  'This sign-in request is not valid.',
  'This sign-in request is not valid. Return to the app and try again.',
];
function fixtureIssuer(issuer) {
  const base = new URL(issuer);
  assert(base.protocol === 'http:' && base.hostname === '127.0.0.1' && !base.username && !base.password && !base.search && !base.hash &&
    /^\/realms\/al-human-[a-f0-9-]{36}$/.test(base.pathname), 'Expected an owned loopback human-fixture issuer');
  return base;
}
function nativeDocument(tab, response, issuer, statuses, paths) {
  assert(response && statuses.includes(response.status()), 'Unexpected native recovery HTTP status');
  assert(response.headers()['content-type']?.split(';')[0]?.trim().toLowerCase() === 'text/html', 'Expected a native HTML document');
  const base = fixtureIssuer(issuer), final = new URL(tab.url()), replied = new URL(response.url());
  for (const url of [final, replied]) assert(url.origin === base.origin && !url.username && !url.password && !url.hash &&
    paths.some(path => url.pathname === base.pathname + path), 'Native recovery left its expected issuer path');
}
async function visibleText(tab, choices) {
  for (const text of choices) {
    const matches = tab.getByText(text, { exact: true });
    for (let i = 0; i < await matches.count(); i++) if (await matches.nth(i).isVisible()) return true;
  }
  return false;
}
async function noCompletionOrPasswordAction(tab) {
  assert(await tab.locator('#kc-passwd-update-form').count() === 0, 'Refused action exposed a password form');
  assert(await tab.getByRole('heading', { name: 'Sign-in complete', exact: true }).count() === 0, 'Refused action completed sign-in');
}

/** Fresh browser contexts have no native auth session. Keycloak26.7.4's
 * LoginActionsService emits400 for these ErrorPage action-token refusals. */
export async function assertNativeActionRefusal(tab, response, issuer, reason) {
  assert(['invalid', 'expired', 'replayed'].includes(reason), 'Unsupported action refusal check');
  nativeDocument(tab, response, issuer, [400], ['/login-actions/action-token']);
  assert(await tab.getByRole('heading', { name: heading, exact: true }).isVisible(), 'Native refusal heading is not visible');
  const messages = reason === 'expired' ? expired : reason === 'replayed' ? [...expired, invalid[0]] : invalid;
  assert(await visibleText(tab, messages), 'Expected native refusal reason is not visible');
  await noCompletionOrPasswordAction(tab);
}
export async function assertNativeRegistrationClosed(tab, response, issuer) {
  nativeDocument(tab, response, issuer, [400], ['/protocol/openid-connect/auth', '/protocol/openid-connect/registrations', '/login-actions/registration']);
  assert(await tab.getByRole('heading', { name: heading, exact: true }).isVisible(), 'Native signup refusal heading is not visible');
  assert(await visibleText(tab, ['Account creation is not available right now.']), 'Native signup-disabled reason is not visible');
  assert(await tab.locator('#kc-register-form').count() === 0, 'Closed signup exposed registration');
  await noCompletionOrPasswordAction(tab);
}
export async function assertNativeLoginPage(tab, response, issuer, { resetClosed = false } = {}) {
  nativeDocument(tab, response, issuer, [200], ['/protocol/openid-connect/auth', '/login-actions/authenticate', '/login-actions/restart']);
  for (const selector of ['#username', '#password', '#kc-login']) assert(await tab.locator(selector).isVisible(), 'Expected a usable native login form');
  if (resetClosed) assert(await tab.getByRole('link', { name: 'Forgot your password?', exact: true }).count() === 0, 'Public reset remained offered');
  await noCompletionOrPasswordAction(tab);
}
export async function assertNativeCredentialRefusal(tab, response, issuer) {
  await assertNativeLoginPage(tab, response, issuer);
  assert(await visibleText(tab, ['The username, email or password is incorrect.']), 'Native credential refusal is not visible');
}
export async function assertNativeResetAcknowledgement(tab, response, issuer) {
  nativeDocument(tab, response, issuer, [200], ['/login-actions/reset-credentials', '/login-actions/authenticate', '/protocol/openid-connect/auth']);
  assert(await visibleText(tab, ['If this account can receive email, instructions will arrive shortly. Check your inbox and junk folder.']),
    'Native neutral reset acknowledgement is not visible');
  await noCompletionOrPasswordAction(tab);
}

/** The callback must verify the engine signature/issuer using its JWKS. Only
 * the verified short deadline survives; unverified JWT payloads confer no proof. */
export async function verifiedHumanActionDeadline(link, issuer, verify, now = Date.now) {
  const base = fixtureIssuer(issuer), url = new URL(link);
  assert(url.origin === base.origin && url.pathname === base.pathname + '/login-actions/action-token' && !url.username && !url.password && !url.hash &&
    url.searchParams.getAll('key').length === 1, 'Expected the owned native action URL');
  const token = url.searchParams.get('key'); assert(token && token.length <= 16384, 'Expected a bounded signed action token');
  const { payload } = await verify(token);
  const current = Math.floor(now() / 1000);
  assert(payload?.iss === issuer && payload.typ === 'reset-credentials' && Number.isSafeInteger(payload.exp) &&
    payload.exp > current && payload.exp <= current + 4, 'Expected a verified fresh short-lived reset action');
  return payload.exp;
}
export function humanExpiryDelayMs(deadline, now = Date.now()) {
  assert(Number.isSafeInteger(deadline) && Number.isSafeInteger(deadline * 1000), 'Expected a verified action deadline');
  const delay = Math.max(0, deadline * 1000 - now) + 1100;
  assert(delay <= 6000 && now - deadline * 1000 < 5000, 'Action expiry wait is outside its bounded fixture window');
  return delay;
}
