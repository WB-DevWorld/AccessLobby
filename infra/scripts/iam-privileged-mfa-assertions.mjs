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
  'private_response_framing_invalid', 'private_response_truncated',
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
const httpCategories = new Set(['success', 'http_refused', 'transport', 'invalid_json', 'response_limit', 'response_framing', 'not_recorded']);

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

/** Keep execution IDs in memory only. A correct factor may enter a distinct
 * native OTP execution copied from the original primary flow; repeating the
 * same execution is refusal, not a reason to submit more codes blindly. */
export async function nativeOtpExecution(page, issuer) {
  const form = await nativeForm(page, '#kc-otp-login-form', issuer, ['/login-actions/authenticate']);
  const action = parseUrl(await form.getAttribute('action'), page.url());
  const execution = action.searchParams.get('execution');
  assert(action.searchParams.getAll('execution').length === 1 &&
    typeof execution === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(execution),
  'Expected one native OTP execution');
  return execution;
}

/** Pinned keycloak.v2 uses field.input(name=username) and therefore the
 * input-error-username container; the base theme's input-error is different. */
export async function assertNativePasswordRefusal(page, response, issuer) {
  nativeDocument(page, response, issuer, ['/protocol/openid-connect/auth', '/login-actions/authenticate', '/login-actions/restart']);
  const form = await nativeForm(page, '#kc-form-login', issuer, ['/login-actions/authenticate']);
  for (const selector of ['#username', '#password', '#kc-login']) {
    const input = form.locator(selector);
    assert(await input.count() === 1 && await input.isVisible() && await input.isEnabled(), 'Expected a usable native password refusal form');
  }
  const error = page.locator('#input-error-username');
  // Owned master intentionally retains its native stock theme. The platform
  // realm selects AccessLobby's exact translation; do not treat generic error
  // text or another realm's message as a credential-refusal proof.
  const expected = new URL(issuer).pathname === '/realms/master' ? 'Invalid username or password.'
    : 'The username, email or password is incorrect.';
  assert(await error.count() === 1 && await error.isVisible() &&
    (await error.innerText()).trim() === expected, 'Expected native password refusal');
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
  // Native keycloak.v2 login-otp uses field.input name=otp (field.ftl
  // renders input-error-otp); configure-totp has its own otp-code error.
  const error = page.locator(enrollment ? '#input-error-otp-code' : '#input-error-otp');
  assert(await error.count() === 1 && await error.isVisible(), 'Expected a visible native OTP refusal');
  const text = (await error.innerText()).trim();
  // As for passwords: master keeps its stock theme, the platform realm uses AccessLobby's own words.
  const expected = new URL(issuer).pathname === '/realms/master'
    ? ['Invalid authenticator code.', 'Please specify authenticator code.']
    : ['That code did not work. Enter the newest 6-digit code from your authenticator app.', 'Enter the 6-digit code from your authenticator app.'];
  assert(expected.includes(text), 'Expected the native OTP refusal reason');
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
      nativeErrorVisible: await visible('#input-error, #input-error-username, #input-error-password, #input-error-otp, #input-error-otp-code, .pf-v5-c-alert.pf-m-danger, .alert-error'),
      completedHeadingVisible: await page.getByRole('heading', { name: 'MFA sign-in complete', exact: true }).isVisible(),
      deniedHeadingVisible: await page.getByRole('heading', { name: 'Additional authentication required', exact: true }).isVisible() };
  } catch { return { inspected: false }; }
}


const assertionRefusals = new Map([
  ['Expected a successful native MFA challenge document', 'native_mfa_document_status'],
  ['Expected native MFA HTML', 'native_mfa_document_type'],
  ['MFA challenge left its expected issuer path', 'native_mfa_issuer_path'],
  ['Expected one visible native MFA form', 'native_mfa_form_visibility'],
  ['Expected a native MFA POST', 'native_mfa_form_method'],
  ['Expected a bounded native MFA form action', 'native_mfa_form_action'],
  ['MFA form action left its issuer', 'native_mfa_form_origin'],
  ['Expected a usable native OTP input', 'native_otp_input'],
  ['Expected a usable native OTP submit', 'native_otp_submit'],
  ['Expected a usable native enrollment input', 'native_enrollment_input'],
  ['Expected a usable native enrollment submit', 'native_enrollment_submit'],
  ['Expected the native fixture enrollment secret', 'native_enrollment_secret_profile'],
  ['Expected a visible native authenticator setup method', 'native_enrollment_method'],
  ['MFA challenge unexpectedly exposed a completed or unrelated action', 'native_mfa_unrelated_action'],
  ['Expected a visible native OTP refusal', 'native_otp_refusal_visibility'],
  ['Expected one native OTP execution', 'native_otp_execution_binding'],
  ['Expected a usable native password refusal form', 'native_password_refusal_form'],
  ['Expected native password refusal', 'native_password_refusal_reason'],
  ['Valid native factor did not advance authentication', 'native_valid_factor_not_accepted'],
  ['Valid native enrollment did not advance authentication', 'native_valid_enrollment_not_accepted'],
  ['Native token issuer binding failed', 'native_token_issuer_binding'],
  ['Native token subject/client binding failed', 'native_token_subject_client_binding'],
  ['Native ID audience binding failed', 'native_id_audience_binding'],
  ['Native original nonce binding failed', 'native_original_nonce_binding'],
  ['Native token deadline binding failed', 'native_token_deadline_binding'],
  ['Native signed access subject binding failed', 'native_access_subject_binding'],
  ['Native console profile was not the built-in master client', 'native_console_profile_refused'],
  ['Native console signed session binding failed', 'native_console_session_binding'],
  ['Native console whoami authority refused', 'native_console_authority_refused'],
  ['Native console access subject conflicted', 'native_console_subject_conflicted'],
  ['Native console access assurance conflicted', 'native_console_assurance_conflicted'],
  ['Native console refresh lineage refused', 'native_console_refresh_lineage_refused'],
  ['Expected the native lightweight master console profile', 'native_console_lightweight_profile_refused'],
  ['Expected signed native ID assurance level two', 'native_id_assurance_not_two'],
  ['Expected signed native access assurance level two', 'native_access_assurance_not_two'],
  ['Expected the native OTP refusal reason', 'native_otp_refusal_reason'],
  ['Authentication did not complete', 'native_callback_not_completed'],
  ['Owned native factor is unavailable', 'native_factor_not_available'],
  ['Wrong enrollment factor produced authorization', 'native_invalid_enrollment_authorized'],
  ['Wrong factor produced authorization', 'native_invalid_factor_authorized'],
  ['Missing factor produced authorization', 'native_missing_factor_authorized'],
]);

/** Map only reviewed fixed assertion messages; arbitrary exception contents
 * never enter artifacts, even if a private library embeds input in them. */
export function nativeMfaAssertionFailureCode(error) {
  try {
    const name = error?.name, message = error?.message;
    return name === 'AssertionError' && assertionRefusals.has(message)
      ? assertionRefusals.get(message) : 'native_assertion_unclassified';
  } catch { return 'native_assertion_unclassified'; }
}


/** Fixed JWT refusal metadata only; never reflect token/error/claim contents. */
export function nativeMfaJwtFailureCode(error) {
  try {
    const code = error?.code, claim = error?.claim, reason = error?.reason;
    if (code === 'ERR_JWT_CLAIM_VALIDATION_FAILED' && ['iss', 'sub', 'iat', 'exp', 'aud', 'nonce'].includes(claim)) {
      return 'native_jwt_' + (reason === 'missing' ? 'missing_' : 'invalid_') + claim;
    }
    return new Map([['ERR_JWT_EXPIRED', 'native_jwt_expired'], ['ERR_JWS_SIGNATURE_VERIFICATION_FAILED', 'native_jwt_signature_refused'],
      ['ERR_JWKS_NO_MATCHING_KEY', 'native_jwt_key_refused']]).get(code) ?? 'native_jwt_unclassified';
  } catch { return 'native_jwt_unclassified'; }
}

/** Inputs are already signature/issuer/time verified. Only the deliberately
 * lightweight built-in master console uses its native bearer-authenticated
 * whoami authority; AccessLobby API clients always keep signed access subjects.
 * No raw identity/session/authority object is returned to public evidence. */
export function assertNativeMfaTokenBinding({ id, access, actor, issuer, nonce, consoleProfile = false,
  authority, priorSid, refresh = false }) {
  const base = fixtureIssuer(issuer);
  assert(id && access && actor && id.iss === issuer && access.iss === issuer, 'Native token issuer binding failed');
  assert(typeof actor.user === 'string' && actor.user.length > 0 && id.sub === actor.user && access.azp === actor.client,
    'Native token subject/client binding failed');
  const audiences = Array.isArray(id.aud) ? id.aud : [id.aud];
  assert(audiences.length === 1 && audiences[0] === actor.client && (id.azp === undefined || id.azp === actor.client),
    'Native ID audience binding failed');
  assert(typeof nonce === 'string' && nonce.length > 0 &&
    (id.nonce === nonce || (consoleProfile === true && refresh === true && priorSid && id.nonce === undefined)), 'Native original nonce binding failed');
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [id, access]) assert(Number.isSafeInteger(claims.iat) && claims.iat > 0 && claims.iat <= now &&
    Number.isSafeInteger(claims.exp) && claims.exp > now && claims.exp > claims.iat, 'Native token deadline binding failed');
  if (!consoleProfile) {
    assert(access.sub === id.sub, 'Native signed access subject binding failed');
    return { assuranceSource: 'signed_access_token' };
  }
  assert(actor.realm === 'master' && actor.client === 'security-admin-console' && base.pathname === '/realms/master',
    'Native console profile was not the built-in master client');
  assert(id.acr === '2', 'Expected signed native ID assurance level two');
  assert(typeof id.sid === 'string' && id.sid.length > 0 && id.sid.length <= 512 && access.sid === id.sid &&
    (priorSid === undefined || priorSid === id.sid), 'Native console signed session binding failed');
  assert(authority?.status === 200 && authority.userId === actor.user && authority.realm === 'master' &&
    Array.isArray(authority.realm_access?.master) && authority.realm_access.master.includes('admin'),
    'Native console whoami authority refused');
  assert(access.sub === undefined || access.sub === id.sub, 'Native console access subject conflicted');
  assert(access.acr === undefined || access.acr === '2', 'Native console access assurance conflicted');
  return { assuranceSource: 'signed_id_and_native_console_whoami', nativeConsoleAuthorityVerified: true,
    nativeConsoleSignedSessionBound: true };
}
