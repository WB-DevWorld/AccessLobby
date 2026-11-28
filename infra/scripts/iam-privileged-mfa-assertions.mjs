/** Disposable native-engine assertions only. Secrets/codes stay in memory;
 * fixed assertion messages never include a credential, action URL, or body.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const toolRefusals = new Set([
  'unsafe_protected_path', 'unsafe_receipt_parent', 'protected_absolute_path_required', 'private_regular_file_required',
  'protected_file_changed', 'exclusive_receipt_required', 'private_receipt_directory_required', 'invalid_configuration',
  'unsupported_privileged_client', 'unsupported_privileged_realm', 'exact_private_targets_required', 'bounded_reference_required',
  'exact_private_origin_required', 'verified_tls_or_private_loopback_required', 'qualified_engine_version_required',
  'safe_browser_client_profile_required', 'exact_privileged_client_required', 'non_native_assurance_mapper_refused',
  'bounded_client_scopes_required', 'bounded_scope_mappers_required', 'bounded_flow_inventory_required',
  'bounded_execution_inventory_required', 'current_browser_flow_required', 'exact_target_not_found', 'bounded_target_state_required',
  'private_admin_operation_refused', 'private_admin_unavailable', 'private_response_limit', 'invalid_private_resource',
  'private_operation_deadline', 'private_bearer_required', 'noninteractive_private_token_pipe_required',
  'private_policy_writer_already_running', 'stale_privileged_policy_plan', 'partial_managed_flow_requires_inspection',
  'primary_flow_copy_mismatch', 'existing_acr_mapping_conflict', 'realm_binding_changed_during_apply',
  'managed_client_policy_not_bound', 'managed_primary_and_loa_order_changed', 'native_level_order_changed',
  'native_loa_and_otp_required', 'native_loa_configuration_changed', 'native_primary_level_required',
  'native_primary_level_configuration_changed', 'client_loa_policy_changed', 'bounded_existing_factor_required',
  'native_admin_audit_without_secret_representation_required', 'stale_or_ambiguous_recovery_target',
  'native_logout_cutoff_not_observed', 'native_recovery_audit_not_confirmed', 'native_recovery_state_not_confirmed',
  'native_recovery_enable_not_confirmed', 'recovery_cleanup_deadline', 'recovery_failure_disable_unconfirmed',
  'private_temporary_password_file_required', 'protected_temporary_password_required', 'apply_cannot_reset_credentials',
  'exact_private_plan_and_receipt_required', 'plan_is_read_only', 'private_mfa_operation_failed',
  'managed_subflow_readback_required', 'managed_provider_readback_required', 'native_execution_priority_required',
]);
const policyStages = new Set(['inspect', 'apply_inspect', 'apply_copy_primary', 'apply_create_wrapper', 'apply_add_cookie',
  'apply_add_authentication', 'apply_add_primary_level', 'apply_primary_condition', 'apply_link_primary',
  'apply_add_strong_level', 'apply_strong_condition', 'apply_strong_otp', 'apply_verify_primary_copy',
  'apply_bind_client', 'apply_readback', 'recover']);
const httpCategories = new Set(['success', 'http_refused', 'transport', 'invalid_json', 'response_limit', 'not_recorded']);

/** Only reviewed fixed tool codes may enter a fixture artifact. Never copy an
 * exception message, token, path, reference, target or arbitrary stdout field.
 */
export function nativeMfaToolFailureCode(value) {
  const code = value && typeof value === 'object' && !Array.isArray(value) ? value.error : undefined;
  return typeof code === 'string' && toolRefusals.has(code) ? code : 'private_tool_refused';
}

export function nativeMfaToolDiagnostic(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value.diagnostic : undefined;
  const diagnostic = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return { stage: policyStages.has(diagnostic.stage) ? diagnostic.stage : 'unclassified',
    httpStatus: Number.isInteger(diagnostic.httpStatus) && diagnostic.httpStatus >= 100 && diagnostic.httpStatus <= 599 ? diagnostic.httpStatus : null,
    httpCategory: httpCategories.has(diagnostic.httpCategory) ? diagnostic.httpCategory : 'not_recorded' };
}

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

/** Fixed boolean/status diagnostics for an owned fixture only. Do not return
 * page text, URLs, query values, cookies, user IDs, or exception messages. */
export async function nativeMfaBrowserDiagnostic(page, response, issuer, callbackOrigin) {
  try {
    const expected = fixtureIssuer(issuer), callback = parseUrl(callbackOrigin), current = parseUrl(page.url());
    assert(callback.protocol === 'http:' && callback.hostname === '127.0.0.1' && Number(callback.port) > 1024 &&
      callback.pathname === '/' && !callback.username && !callback.password && !callback.search && !callback.hash,
    'Expected owned callback origin');
    const visible = async selector => {
      const values = page.locator(selector);
      for (let i = 0; i < Math.min(4, await values.count()); i++) if (await values.nth(i).isVisible()) return true;
      return false;
    };
    const status = response?.status();
    return { inspected: true, httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
      htmlResponse: response?.headers()['content-type']?.split(';')[0]?.trim().toLowerCase() === 'text/html',
      issuerDocument: current.origin === expected.origin && current.pathname.startsWith(expected.pathname + '/'),
      callbackDocument: current.origin === callback.origin && current.pathname === '/callback',
      usernameVisible: await visible('#username'), passwordVisible: await visible('#password'), loginVisible: await visible('#kc-login'),
      otpChallengeVisible: await visible('#kc-otp-login-form'), enrollmentVisible: await visible('#kc-totp-settings-form'),
      passwordActionVisible: await visible('#kc-passwd-update-form'),
      nativeErrorVisible: await visible('#input-error, #input-error-otp-code, .pf-v5-c-alert.pf-m-danger, .alert-error'),
      completedHeadingVisible: await page.getByRole('heading', { name: 'MFA sign-in complete', exact: true }).isVisible(),
      deniedHeadingVisible: await page.getByRole('heading', { name: 'Additional authentication required', exact: true }).isVisible() };
  } catch { return { inspected: false }; }
}
