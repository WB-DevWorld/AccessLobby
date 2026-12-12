// Classify a failed sign-in callback by cause. A person sees a page that says
// what happened and what to do next; operators get one fixed, categorical log
// reason. Peer apps can copy this table: it lists only codes the AccessLobby API
// actually returns. Never log or display upstream text, tokens or URLs.
import { errors } from 'jose';

/** HTTP status for each outcome. Only `unavailable` means an outage. */
export const outcomeStatus = Object.freeze({
  access_denied: 403, // Signed in, but this person may not enter this app now.
  session_ended: 401, // The sign-in ended or expired before the app finished.
  rate_limited: 429, // A bounded AccessLobby limit refused the request.
  invalid_callback: 400, // The callback or its tokens failed local validation.
  configuration: 500, // The app's issuer/client/API setup does not match.
  entry_unavailable: 503, // The required entry check could not be completed.
  unavailable: 502, // Network error, timeout, 5xx or malformed upstream reply.
});

const reasons = new Set([
  'application_entry_denied', 'application_unavailable', 'identity_suspended', 'receipt_refused',
  'api_token_rejected', 'session_ended', 'missing_session', 'authentication_expired', 'signed_out_during_sign_in',
  'session_receipt_limit', 'request_budget_exceeded', 'api_rate_limited',
  'callback_state_invalid', 'authorization_error', 'token_exchange_rejected', 'id_token_rejected',
  'access_token_rejected', 'fresh_authentication_required',
  'issuer_metadata_mismatch', 'token_client_rejected', 'token_response_incomplete', 'session_receipt_unavailable',
  'access_token_session_missing', 'api_unexpected_refusal',
  'entry_check_unavailable', 'upstream_unavailable', 'upstream_timeout', 'upstream_invalid_response',
]);

// Exact `${status} ${error}` pairs returned by /v1/me (withPerson, peer-session
// issuance) and /v1/application-entry. An unknown pair is never treated as a
// permission decision.
const apiRefusals = Object.freeze({
  '403 application_entry_denied': ['access_denied', 'application_entry_denied'],
  '403 application_unavailable': ['access_denied', 'application_unavailable'],
  '403 identity_suspended': ['access_denied', 'identity_suspended'],
  '401 invalid_peer_session': ['access_denied', 'receipt_refused'],
  '401 unauthorized': ['access_denied', 'api_token_rejected'],
  '401 session_ended': ['session_ended', 'session_ended'],
  '401 missing_session': ['session_ended', 'missing_session'],
  '429 session_receipt_limit': ['rate_limited', 'session_receipt_limit'],
  '429 request_budget_exceeded': ['rate_limited', 'request_budget_exceeded'],
  '400 session_receipt_unavailable': ['configuration', 'session_receipt_unavailable'],
});

// Fixed upstream codes that may be logged next to the reason.
const loggableCodes = new Set([
  ...Object.keys(apiRefusals).map(pair => pair.split(' ')[1]), 'identity_unavailable', 'session_service_unavailable',
  'invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_request', 'unsupported_grant_type', 'invalid_scope',
  'access_denied', 'login_required', 'interaction_required', 'consent_required', 'temporarily_unavailable', 'server_error',
]);

export class SignInFailure extends Error {
  constructor(outcome, reason, { upstreamError, retryAfter } = {}) {
    if (!Object.hasOwn(outcomeStatus, outcome)) throw new TypeError('Unknown sign-in outcome');
    super(`Sign-in ${outcome}`);
    this.name = 'SignInFailure';
    this.outcome = outcome;
    this.reason = reasons.has(reason) ? reason : 'upstream_invalid_response';
    this.status = outcomeStatus[outcome];
    if (loggableCodes.has(upstreamError)) this.upstreamError = upstreamError;
    if (Number.isSafeInteger(retryAfter) && retryAfter > 0 && retryAfter <= 3600) this.retryAfter = retryAfter;
  }
}

/** Read a small JSON `error` code; anything else is treated as absent. */
export async function readErrorCode(response) {
  try {
    const text = await response.text();
    if (text.length > 4096) return undefined;
    const code = JSON.parse(text)?.error;
    return typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : undefined;
  } catch { return undefined; }
}

const retryAfterSeconds = response => {
  const value = response?.headers?.get?.('retry-after');
  return value && /^\d{1,4}$/.test(value) ? Number(value) : undefined;
};

/** Map one non-2xx AccessLobby API reply to its outcome. */
export function classifyApiRefusal(status, code, retryAfter) {
  const known = apiRefusals[`${status} ${code}`];
  if (known) return new SignInFailure(known[0], known[1], { upstreamError: code, retryAfter });
  if (status >= 500) return new SignInFailure('unavailable', 'upstream_unavailable', { upstreamError: code });
  if (status === 429) return new SignInFailure('rate_limited', 'api_rate_limited', { retryAfter });
  return new SignInFailure('configuration', 'api_unexpected_refusal', { upstreamError: code });
}

export async function apiRefusal(response) {
  return classifyApiRefusal(response.status, await readErrorCode(response), retryAfterSeconds(response));
}

/** Token endpoint refusal: 5xx is an outage, client errors are setup, other 4xx a bad or reused code. */
export async function tokenRefusal(response) {
  const code = await readErrorCode(response);
  if (response.status >= 500 || response.status === 429) return new SignInFailure('unavailable', 'upstream_unavailable', { upstreamError: code });
  if (code === 'invalid_client' || code === 'unauthorized_client') {
    return new SignInFailure('configuration', 'token_client_rejected', { upstreamError: code });
  }
  return new SignInFailure('invalid_callback', 'token_exchange_rejected', { upstreamError: code });
}

// JWKS fetch failures are outages; every other JOSE error is a token that did
// not validate locally (signature, claims, expiry, algorithm or unknown key).
const transientJose = new Set(['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID']);

/** Classify anything thrown while handling the callback. */
export function classifyCallbackError(error, stage) {
  if (error instanceof SignInFailure) return error;
  if (error instanceof errors.JOSEError && !transientJose.has(error.code)) {
    if (stage === 'id_token_validation') return new SignInFailure('invalid_callback', 'id_token_rejected');
    if (stage === 'access_token_validation') return new SignInFailure('invalid_callback', 'access_token_rejected');
  }
  if (error?.name === 'TimeoutError' || error instanceof errors.JWKSTimeout) return new SignInFailure('unavailable', 'upstream_timeout');
  if (error instanceof SyntaxError) return new SignInFailure('unavailable', 'upstream_invalid_response');
  return new SignInFailure('unavailable', 'upstream_unavailable');
}

const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const accessMessages = {
  application_unavailable: 'This app is not currently accepting AccessLobby sign-ins for your account.',
  api_token_rejected: 'This app is not currently accepting AccessLobby sign-ins for your account.',
  identity_suspended: 'Your AccessLobby account is not active right now, so this app cannot let you in.',
};

/** Page options for the shared page template. Text is fixed; only the request ID varies. */
export function failurePage(failure, { requestId, appsUrl } = {}) {
  const reference = requestId ? `<p class="muted">Reference: <span class="code">${escape(requestId)}</span></p>` : '';
  const actions = (...links) => `<div class="actions">${links.join('')}</div>`;
  const signIn = (label = 'Try signing in again', primary = true) => `<a class="button${primary ? ' button-primary' : ''}" href="/login">${label}</a>`;
  const home = '<a class="button" href="/">Return home</a>';
  switch (failure.outcome) {
    case 'access_denied': return {
      title: 'You don\'t have access to this app yet',
      eyebrow: 'Signed in to AccessLobby',
      message: `${accessMessages[failure.reason] ?? 'Your access to this app has not been granted or has ended.'} No account was created in this app.`,
      content: `<div class="panel"><h2>What to do next</h2><p>Ask the app owner to give your AccessLobby account access to this app, then sign in again.</p>${
        appsUrl ? `<p><a href="${escape(appsUrl)}">See the apps you can use in AccessLobby</a></p>` : ''}</div>${
        actions(signIn('Sign in again', false), home)}${reference}`,
    };
    case 'session_ended': return {
      title: 'Sign-in session ended',
      message: 'Your sign-in ended or expired before this app could finish. No account was created. Sign in again to continue.',
      content: `${actions(signIn('Sign in'), home)}${reference}`,
    };
    case 'rate_limited': return {
      title: 'Please wait before trying again',
      message: failure.reason === 'session_receipt_limit'
        ? 'Your AccessLobby sign-in is already open in this app too many times. Close other tabs or sign out of this app elsewhere, wait a minute, then try again.'
        : 'AccessLobby is receiving too many requests right now. Wait a moment, then try again. No account changes were made.',
      content: `${actions(signIn(), home)}${reference}`,
    };
    case 'invalid_callback': return {
      title: 'We could not complete sign-in',
      message: failure.reason === 'callback_state_invalid' || failure.reason === 'authorization_error'
        ? 'The sign-in request may have expired or already been used. No account changes were made.'
        : 'The sign-in response could not be verified or has expired. No account changes were made.',
      content: `${actions(signIn(), home)}${reference}`,
    };
    case 'configuration': return {
      title: 'This app\'s sign-in setup needs attention',
      message: 'This app could not finish signing you in because of a setup problem on the app\'s side. No account changes were made. Please tell the app owner and include the reference below.',
      content: `${actions(home)}${reference}`,
    };
    case 'entry_unavailable': return {
      title: 'App entry check unavailable',
      message: 'The app cannot check entry now. Please try again later.',
      content: `${actions(home)}${reference}`,
    };
    default: return {
      title: 'The sign-in service is temporarily unavailable',
      message: 'No account changes were made. Please return home and try again.',
      content: `<div class="actions"><a class="button button-primary" href="/">Return home</a></div>${reference}`,
    };
  }
}
