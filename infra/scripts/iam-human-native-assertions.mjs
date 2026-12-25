/** Assertions for the disposable native engine only. Never return/log an action
 * URL, signed token, subject, or password. Native engine evidence is separate
 * from the assertion unit fixture and from any deployed recovery channel. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const heading = 'We could not complete that request';
const expired = [
  'This step has expired or was already used. Start sign-in again.',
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
  // Pinned LoginActionsService's fresh-context IS_ACTIVE failure uses
  // EXPIRED_ACTION_TOKEN_NO_SESSION (the combined wording). A used-token
  // marker instead uses EXPIRED_ACTION (expired[0]); it cannot prove expiry.
  const messages = reason === 'expired' ? [expired[1]] : reason === 'replayed' ? [...expired, invalid[0]] : invalid;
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

/** Pin the original native reset session before requesting the short action.
 * CookiePathResolver uses /realms/{realm}/, so cookies(issuer) would exclude
 * these cookies at the issuer URL without its trailing slash.26.7.4 also signs
 * and base64-encodes AUTH_SESSION_ID; it is not a raw root-session identifier.
 * Native loopback HTTP may store Secure cookies that URL-scoped Playwright
 * queries before 1.66 exclude. Inspect this owned context's stored cookies, then require
 * the exact issuer host and realm path; never treat URL applicability as proof.
 * Keep only the engine-issued SHA384 root hash and the exact form's tab ID.
 * The later native HS512 acceptance authenticates the action before its root
 * is compared with this hash. No cookie decoding supplies token authority. */
export async function nativeResetSessionBinding(tab, response, issuer, clientId, record = () => {}) {
  nativeDocument(tab, response, issuer, [200], ['/login-actions/reset-credentials']);
  const base = fixtureIssuer(issuer), form = tab.locator('#kc-reset-password-form');
  assert(await form.count() === 1 && await form.isVisible() && (await form.getAttribute('method'))?.toLowerCase() === 'post',
    'Expected the original owned native reset form');
  const action = new URL(await form.getAttribute('action'), tab.url());
  assert(action.origin === base.origin && !action.username && !action.password && !action.hash &&
    action.pathname === base.pathname + '/login-actions/reset-credentials', 'Native reset form left its owned issuer action');
  const cookies = await tab.context().cookies();
  const applicable = await tab.context().cookies(tab.url());
  // AccessLobby's image puts "__Secure-" in front of the engine's own names.
  const named = name => value => value.name === name || value.name === '__Secure-' + name;
  const sessions = cookies.filter(named('AUTH_SESSION_ID'));
  const hashes = cookies.filter(named('KC_AUTH_SESSION_HASH'));
  // Native CookieProvider may quote a standard-base64 cookie value. Pinned
  // authChecker.js removes exactly one balanced pair; never decode escapes or
  // percent encodings, or accept a different-length/different-alphabet hash.
  const wireHash = hashes.length === 1 ? hashes[0].value : null;
  const sessionHash = typeof wireHash === 'string' && /^[A-Za-z0-9+/]{64}$/.test(wireHash) ? wireHash
    : typeof wireHash === 'string' && /^"[A-Za-z0-9+/]{64}"$/.test(wireHash) ? wireHash.slice(1, -1) : null;
  const tabId = action.searchParams.get('tab_id');
  const facts = { authSessionCookiePresent: sessions.length === 1 && sessions[0].value.length > 0 && sessions[0].value.length <= 4096,
    authSessionHashCookiePresent: hashes.length === 1,
    authSessionHashIsSha384: sessionHash !== null,
    cookieRealmPathMatched: sessions.length === 1 && hashes.length === 1 &&
      [sessions[0], hashes[0]].every(cookie => cookie.path === base.pathname + '/' && cookie.domain === base.hostname),
    formClientMatched: action.searchParams.getAll('client_id').length === 1 && action.searchParams.get('client_id') === clientId,
    formTabBounded: action.searchParams.getAll('tab_id').length === 1 && typeof tabId === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(tabId) };
  record({ ...facts, authSessionCookieUrlApplicable: applicable.some(named('AUTH_SESSION_ID')),
    authSessionHashCookieUrlApplicable: applicable.some(named('KC_AUTH_SESSION_HASH')),
    authSessionCookieSecure: sessions.length === 1 && sessions[0].secure === true,
    authSessionHashCookieSecure: hashes.length === 1 && hashes[0].secure === true,
    authSessionHashQuoted: typeof wireHash === 'string' && /^"[A-Za-z0-9+/]{64}"$/.test(wireHash) });
  assert(Object.values(facts).every(value => value === true), 'Native original reset session binding was unavailable');
  return { rootSessionHash: sessionHash, tabId };
}

/** The supplied authority must validate the exact token before returning its
 * metadata. Public OIDC JWTs use JWKS; native internal HS512 actions instead
 * require the pinned engine's signature/current-time acceptance below. */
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

/** The pinned native action endpoint is the HS512 verification authority.
 * Read metadata ONLY AFTER its exact delivered link reached UPDATE_PASSWORD in
 * a fresh cookie-free context. This is not public-JWKS verification or a token
 * decoder that establishes authority on its own. The caller must not submit. */
export async function nativeValidatedHumanActionPayload(tab, response, link, issuer, binding) {
  const base = fixtureIssuer(issuer), delivered = new URL(link);
  assert(delivered.origin === base.origin && delivered.pathname === base.pathname + '/login-actions/action-token' &&
    !delivered.username && !delivered.password && !delivered.hash && delivered.searchParams.getAll('key').length === 1,
  'Expected the exact owned native action');
  nativeDocument(tab, response, issuer, [200], ['/login-actions/action-token', '/login-actions/required-action', '/login-actions/reset-credentials']);
  let request = response.request(), reached = false;
  for (let count = 0; request && count < 8; count++, request = request.redirectedFrom()) {
    const url = new URL(request.url());
    assert(request.method() === 'GET' && url.origin === base.origin && !url.username && !url.password && !url.hash &&
      url.pathname.startsWith(base.pathname + '/'), 'Native action left its owned GET chain');
    if (url.href === delivered.href) reached = true;
  }
  assert(reached && request === null, 'Native action response was not bound to the exact delivered link');
  const form = tab.locator('#kc-passwd-update-form');
  assert(await form.count() === 1 && await form.isVisible() && (await form.getAttribute('method'))?.toLowerCase() === 'post',
    'Native engine did not accept the action into the expected password form');
  const action = new URL(await form.getAttribute('action'), tab.url());
  assert(action.origin === base.origin && !action.username && !action.password && !action.hash &&
    action.pathname === base.pathname + '/login-actions/required-action' && action.searchParams.getAll('execution').length === 1 &&
    action.searchParams.get('execution') === 'UPDATE_PASSWORD', 'Unexpected native action after token validation');
  for (const selector of ['#password-new', '#password-confirm', 'button#kc-submit[type="submit"]']) {
    const input = form.locator(selector); assert(await input.count() === 1 && await input.isVisible() && await input.isEnabled(), 'Expected a usable native password action');
  }
  assert(await tab.locator('[aria-invalid="true"], .pf-v5-c-alert.pf-m-danger').count() === 0 &&
    await tab.getByRole('heading', { name: heading, exact: true, includeHidden: true }).count() === 0 &&
    await tab.getByRole('heading', { name: 'Sign-in complete', exact: true, includeHidden: true }).count() === 0,
  'Native acceptance exposed an error or completed authentication');
  const token = delivered.searchParams.get('key');
  assert(token && token.length <= 16384, 'Expected bounded native token metadata');
  const parts = token.split('.'); assert(parts.length === 3 && parts.every(part => /^[A-Za-z0-9_-]+$/.test(part)), 'Expected native signed token metadata');
  // The engine has now authenticated these same bytes, including their exp.
  const decode = part => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(part, 'base64url')));
  const header = decode(parts[0]), payload = decode(parts[1]);
  assert(header.alg === 'HS512' && header.typ === 'JWT', 'Unexpected pinned native action signing profile');
  const compound = typeof payload.asid === 'string' && payload.asid.length <= 768 ? payload.asid.split('.') : [];
  const originalRootMatches = compound.length === 3 && /^[A-Za-z0-9_-]{1,256}$/.test(compound[0]) &&
    typeof binding?.rootSessionHash === 'string' && /^[A-Za-z0-9+/]{64}$/.test(binding.rootSessionHash) &&
    createHash('sha384').update(compound[0], 'utf8').digest('base64') === binding.rootSessionHash;
  assert(binding && typeof binding.userId === 'string' && typeof binding.clientId === 'string' && originalRootMatches &&
    typeof binding.tabId === 'string' && binding.tabId.length > 0 && typeof binding.clientUuid === 'string' && binding.clientUuid.length > 0 &&
    payload.sub === binding.userId && payload.azp === binding.clientId &&
    compound[1] === binding.tabId && compound[2] === binding.clientUuid && payload.iss === issuer &&
    (payload.aud === issuer || (Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === issuer)),
  'Native action metadata did not bind its original owned person/client/session');
  return { payload };
}
export function humanExpiryDelayMs(deadline, now = Date.now()) {
  assert(Number.isSafeInteger(deadline) && Number.isSafeInteger(deadline * 1000), 'Expected a verified action deadline');
  const delay = Math.max(0, deadline * 1000 - now) + 1100;
  assert(delay <= 6000 && now - deadline * 1000 < 5000, 'Action expiry wait is outside its bounded fixture window');
  return delay;
}
