/** Independent OIDC relying-party example; no AccessLobby source imports. */
import http from 'node:http';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { mayViewPrivate } from './policy.mjs';
import { verifyLogoutToken, removeSessions, matchesLogout } from './logout.mjs';
import { AccountLinks } from './account-links.mjs';
import { appEntryRequired, publicRegistrationEnabled, notesEnabled, consumerOrigin, optionalLink, discoveryCacheSeconds } from './config.mjs';
import { Notes, NoteError, notesList, noteEditor, testNotesNotice } from './notes.mjs';
import { traceRequest } from './diagnostics.mjs';
import { loadMemberships, selectedMembership } from './memberships.mjs';
import { AppEntryError, loadAppEntry } from './app-entry.mjs';
import { InvalidSessionReceipt, negotiatePeerSession, PeerSessionReconciler } from './peer-sessions.mjs';
import { SignInFailure, apiRefusal, classifyApiRefusal, classifyCallbackError, failurePage, tokenRefusal } from './sign-in-failures.mjs';
import { setBounded, sweepExpired } from './bounded-maps.mjs';

const required = name => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const origin = consumerOrigin(required('CONSUMER_ORIGIN'));
const issuer = required('OIDC_ISSUER');
const clientId = required('OIDC_CLIENT_ID');
const api = required('ACCESSLOBBY_API_URL');
const callback = `${origin}/callback`;
const port = Number(process.env.PORT || '4000');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
const grants = new Set((process.env.GRANTED_PERSON_IDS || '').split(',').filter(Boolean));
const registrationEnabled = publicRegistrationEnabled();
const entryRequired = appEntryRequired();
const notesMode = notesEnabled();
const appsUrl = optionalLink(process.env.ACCESSLOBBY_APPS_URL, 'ACCESSLOBBY_APPS_URL');
const discoveryReuseMs = discoveryCacheSeconds() * 1000;
if (notesMode && !entryRequired) throw new Error('Enben Notes requires APP_ENTRY_REQUIRED=true');
const notes = new Notes();
const secure = new URL(origin).protocol === 'https:';
const flowName = secure ? '__Host-ref-flow' : 'ref-flow';
const sessionName = secure ? '__Host-ref-session' : 'ref-session';
const legacyName = secure ? '__Host-ref-legacy' : 'ref-legacy';
const pendingName = secure ? '__Host-ref-pending' : 'ref-pending';
const flows = new Map();
const sessions = new Map();
const legacySessions = new Map();
const pendingAccounts = new Map();
const legacyFailures = new Map();
const links = new AccountLinks();
const processedLogoutTokens = new Map();
const callbackAttempts = new Set();
const peerSessions = new PeerSessionReconciler(api, clientId);
// Caps bound memory under anonymous load; the periodic sweep drops expired entries.
const limits = { flows: 10000, sessions: 10000, pendingAccounts: 10000, legacySessions: 1000, legacyFailures: 10000 };
setInterval(() => {
  const now = Date.now();
  sweepExpired(flows, flow => flow.expires <= now, now);
  sweepExpired(sessions, session => !(session.expires > now), now);
  sweepExpired(pendingAccounts, pending => !(pending.expires > now && pending.setupExpires > now), now);
  sweepExpired(legacySessions, legacy => legacy.expires <= now, now);
  sweepExpired(legacyFailures, attempts => attempts.until <= now, now);
  sweepExpired(processedLogoutTokens, until => until < now, now);
}, 60000).unref();
for (const url of [origin, issuer, api]) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
    throw new Error('HTTPS required outside localhost');
  }
}
const random = () => randomBytes(32).toString('base64url');
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
const cookies = request => Object.fromEntries((request.headers.cookie || '').split(';').map(part => part.trim().split('=', 2)).filter(pair => pair.length === 2));
const send = (response, status, body, headers = {}) => {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
  response.end(body);
};
const sendHealth = (response, status, state) => {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify({ status: state }));
};
const redirect = (response, location, setCookies = []) => send(response, 303, '', { location, 'set-cookie': setCookies });
const html = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const page = ({ title, eyebrow = notesMode ? 'Enben Notes' : 'Reference app', heading = title, message = '', content = '' }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${html(title)}</title>
<style>
:root{color-scheme:light dark;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f4f7fb;color:#10203f}*{box-sizing:border-box}body{margin:0;min-height:100vh;background:linear-gradient(180deg,#f5f8fd,#edf3fb);color:#10203f}main{width:min(760px,calc(100% - 32px));margin:48px auto}.brand{display:flex;align-items:center;gap:10px;font-weight:800;color:#07377d;margin-bottom:40px}.brand-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:#1760df;color:#fff}.card{background:#fff;border:1px solid #d7e2f1;border-radius:24px;padding:clamp(24px,5vw,48px);box-shadow:0 18px 50px rgba(31,67,120,.10)}.eyebrow{text-transform:uppercase;letter-spacing:.12em;font-weight:800;font-size:.78rem;color:#0b5dde;margin:0 0 12px}h1{font-size:clamp(2rem,7vw,3.4rem);line-height:1.03;margin:0 0 18px}h2{font-size:1.2rem;margin:28px 0 12px}p{font-size:1.05rem;line-height:1.65;color:#526683}.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:28px}.button,button{appearance:none;border:1px solid #bfd0e7;border-radius:12px;background:#fff;color:#10203f;font:inherit;font-weight:750;padding:13px 18px;min-height:48px;text-decoration:none;cursor:pointer}.button-primary{background:#145de0;border-color:#145de0;color:#fff}.button-danger{border-color:#d7a8a8;color:#8e2020}.panel{margin-top:22px;padding:18px;border-radius:16px;background:#edf4ff;border:1px solid #cbdcf8}.panel-warning{background:#fff8e9;border-color:#f1d397}.stack{display:grid;gap:14px}.stack form{margin:0}.muted{font-size:.92rem;color:#6c7f9e}.code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.88rem;overflow-wrap:anywhere}.inline-form{display:inline}.legacy-form{display:grid;gap:12px;max-width:420px}.legacy-form label{font-weight:700}.legacy-form input{width:100%;min-height:46px;border:1px solid #bfd0e7;border-radius:10px;padding:10px 12px;font:inherit;background:#fff;color:#10203f}.identifier-list{display:grid;gap:12px}.identifier-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;border-bottom:1px solid #cbdcf8;padding-bottom:12px}.identifier-row:last-child{border-bottom:0;padding-bottom:0}.identifier-row p{margin:0}.identifier-row .copy-button{min-height:44px;padding:9px 13px}.identifier-note{margin:16px 0 0;font-size:.92rem}@media(max-width:560px){main{width:min(100% - 20px,760px);margin:20px auto}.card{padding:22px}.identifier-row{grid-template-columns:1fr}.identifier-row .copy-button{width:100%}}@media (prefers-color-scheme:dark){:root{background:#071326;color:#eef5ff}body{background:linear-gradient(180deg,#071326,#091a31);color:#eef5ff}.brand{color:#dbeaff}.card{background:#0d1d34;border-color:#294261}.eyebrow{color:#7fb0ff}p,.muted{color:#b7c9e6}.button,button{background:#102541;border-color:#365477;color:#eef5ff}.button-primary{background:#2d70e8;border-color:#2d70e8}.panel{background:#112a4c;border-color:#2d4e78}.panel-warning{background:#352a12;border-color:#745b21}.legacy-form input{background:#0a182c;border-color:#365477;color:#eef5ff}.identifier-row{border-color:#2d4e78}}
</style>
${notesMode ? '<style>.notes-form{display:grid;gap:12px}.notes-form label{font-weight:700}.notes-form input,.notes-form textarea{width:100%;min-height:48px;border:1px solid #bfd0e7;border-radius:10px;padding:12px;font:inherit;color:inherit;background:transparent}.notes-form textarea{resize:vertical}.note-list{list-style:none;padding:0;display:grid;gap:12px}.note-list li{border:1px solid #bfd0e7;border-radius:12px;padding:14px;min-width:0}.note-link{display:block;min-height:44px;line-height:1.6;color:inherit;font-weight:750;overflow-wrap:anywhere}.note-preview{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid #0b5dde;outline-offset:4px}@media(prefers-color-scheme:dark){a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible{outline-color:#7fb0ff}}</style>' : ''}
</head>
<body>
<main>
<div class="brand"><span class="brand-mark" aria-hidden="true">${notesMode ? 'E' : 'A'}</span><span>${notesMode ? 'Enben Notes' : 'AccessLobby reference app'}</span></div>
<section class="card">
<p class="eyebrow">${html(eyebrow)}</p>
<h1>${html(heading)}</h1>
${message ? `<p>${html(message)}</p>` : ''}
${content}
</section>
</main>
<script>
document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', async () => {
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(button.dataset.copy || '');
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    window.setTimeout(() => { button.textContent = original; }, 1800);
  });
});
</script>
</body>
</html>`;
const sendPage = (response, status, options, headers = {}) => send(response, status, page(options), headers);
const formBody = async (request, limit = 1024) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) return null;
  return new URLSearchParams(Buffer.concat(chunks).toString());
};
async function checkSession(response, store, id, session) {
  const expireSetup = () => {
    if (store !== pendingAccounts || Number.isFinite(session?.setupExpires) && session.setupExpires > Date.now()) return false;
    if (store.get(id) === session) store.delete(id);
    return true;
  };
  let result = expireSetup() ? 'ended' : await peerSessions.check(store, id, session);
  // Pending account choice has its own short window. Waiting on admission or a
  // receipt must not extend it to the independent authentication lifetime.
  if (expireSetup()) result = 'ended';
  if (result === 'active') return true;
  const unavailable = result === 'unavailable';
  // Do not clear a browser cookie here: an older in-flight request may finish
  // after a different OIDC callback has installed a fresh session cookie.
  sendPage(response, unavailable ? 503 : 401, {
    title: unavailable ? 'Session check unavailable' : 'Sign in required',
    message: unavailable ? 'The app cannot check your session now. Please try again later.' : 'Sign in again to continue using this app.',
    content: unavailable ? '' : '<div class="actions"><a class="button button-primary" href="/login">Sign in</a><a class="button" href="/">Return home</a></div>',
  });
  return false;
}
async function checkAppEntry(response, session) {
  if (!entryRequired) return true;
  try { await loadAppEntry(api, session, clientId); return true; }
  catch (error) {
    const denied = error instanceof AppEntryError && error.status === 403;
    if (error instanceof AppEntryError && error.httpStatus === 401) {
      sendPage(response, 401, { title: 'Sign in required', message: 'Sign in again to continue using this app.',
        content: '<div class="actions"><a class="button button-primary" href="/login">Sign in</a><a class="button" href="/">Return home</a></div>' });
      return false;
    }
    sendPage(response, denied ? 403 : 503, {
      title: denied ? 'Entry to this app is unavailable' : 'App entry check unavailable',
      message: denied ? 'Your access to this app has not been granted or has ended.' : 'The app cannot check entry now. Please try again later.',
    });
    return false;
  }
}

// Discovery metadata is reused briefly and one key set is kept per JWKS URI, so
// a callback does not refetch issuer metadata and keys on every request. jose's
// remote key set refreshes itself on key rotation (unknown kid) and on expiry.
let discoveryCache, discoveryInFlight;
const keySets = new Map();
async function fetchDiscovery() {
  const response = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Discovery failed');
  const doc = await response.json();
  const mismatch = () => new SignInFailure('configuration', 'issuer_metadata_mismatch');
  if (doc.issuer !== issuer) throw mismatch();
  for (const item of [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri, doc.end_session_endpoint]) {
    let itemOrigin;
    try { itemOrigin = new URL(item).origin; } catch { throw mismatch(); }
    if (itemOrigin !== new URL(issuer).origin) throw mismatch();
  }
  return doc;
}
async function discover({ fresh = false } = {}) {
  if (!fresh && discoveryCache && discoveryCache.until > Date.now()) return discoveryCache.doc;
  if (!fresh && discoveryInFlight) return discoveryInFlight;
  const pending = fetchDiscovery().then(doc => {
    if (discoveryReuseMs > 0) discoveryCache = { doc, until: Date.now() + discoveryReuseMs };
    return doc;
  });
  if (!fresh) {
    discoveryInFlight = pending;
    pending.finally(() => { if (discoveryInFlight === pending) discoveryInFlight = undefined; }).catch(() => {});
  }
  return pending;
}
function issuerKeys(doc) {
  let keys = keySets.get(doc.jwks_uri);
  if (!keys) {
    if (keySets.size >= 4) keySets.clear();
    keys = createRemoteJWKSet(new URL(doc.jwks_uri));
    keySets.set(doc.jwks_uri, keys);
  }
  return keys;
}

async function sharedLogoutDestination(session) {
  const doc = await discover();
  if (session?.accessToken) {
    const response = await fetch(`${api}/v1/session/end`, { method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(5000) });
    if (response.status !== 404) {
      if (response.status !== 200) throw new Error('Shared logout marker unavailable');
      const result = await response.json();
      if (result.contract !== 'accesslobby.browser-session.v0.1' || result.ended !== true) throw new Error('Invalid logout marker');
    }
  }
  const logout = new URL(doc.end_session_endpoint);
  logout.searchParams.set('client_id', clientId);
  logout.searchParams.set('post_logout_redirect_uri', `${origin}/`);
  return logout.href;
}

function createConsumerSession(person, localUserId) {
  const id = random();
  setBounded(sessions, id, {
    personId: person.personId,
    localUserId,
    issuer: person.issuer,
    subject: person.subject,
    sid: person.sid,
    expires: person.expires,
    accessToken: person.accessToken, // Server memory only; the cookie holds an opaque session key.
    ...(Object.hasOwn(person, 'peerSession') ? { peerSession: person.peerSession } : {}),
    selectedOrganizationId: null,
  }, limits.sessions);
  return id;
}

async function handle(request, response, trace) {
  const path = new URL(request.url, origin);
  if (request.method === 'GET' && path.pathname === '/health/live') {
    return sendHealth(response, 200, 'ok');
  }
  if (request.method === 'GET' && path.pathname === '/health/ready') {
    try {
      const [, apiResponse] = await Promise.all([
        discover({ fresh: true }),
        fetch(`${api}/health/ready`, { signal: AbortSignal.timeout(5000) }),
      ]);
      if (!apiResponse.ok || (await apiResponse.json()).status !== 'ready') throw new Error('API unavailable');
      return sendHealth(response, 200, 'ready');
    } catch {
      return sendHealth(response, 503, 'unavailable');
    }
  }
  const jar = cookies(request);
  const legacy = legacySessions.get(jar[legacyName]);
  const activeLegacy = legacy && legacy.expires > Date.now() ? legacy : null;
  const pending = pendingAccounts.get(jar[pendingName]);
  const activePending = pending && pending.expires > Date.now() && pending.setupExpires > Date.now() ? pending : null;

  if (path.pathname === '/legacy-login' && request.method === 'POST') {
    if (!process.env.LEGACY_TEST_USERNAME || !process.env.LEGACY_TEST_PASSWORD_SCRYPT) {
      return sendPage(response, 404, { title: 'Existing-account sign-in is not available', message: 'This reference app has no older account system configured.' });
    }
    if (request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Please use the form on this app to continue.' });
    const remote = request.socket.remoteAddress || 'unknown';
    const attempts = legacyFailures.get(remote) || { count: 0, until: Date.now() + 300000 };
    if (attempts.until < Date.now()) { attempts.count = 0; attempts.until = Date.now() + 300000; }
    if (attempts.count >= 5) return sendPage(response, 429, { title: 'Please wait before trying again', message: 'Too many unsuccessful attempts were made from this connection.' });
    const fields = await formBody(request);
    if (!fields) return sendPage(response, 413, { title: 'Form too large', message: 'Please return and try again.' });
    const [salt, expected] = (process.env.LEGACY_TEST_PASSWORD_SCRYPT || '').split(':');
    const actual = salt && fields.get('password') ? scryptSync(fields.get('password'), salt, 32) : null;
    const expectedBytes = expected ? Buffer.from(expected, 'base64url') : null;
    if (!process.env.LEGACY_TEST_USERNAME || fields.get('username') !== process.env.LEGACY_TEST_USERNAME ||
        !actual || !expectedBytes || expectedBytes.length !== 32 || !timingSafeEqual(actual, expectedBytes)) {
      attempts.count++;
      setBounded(legacyFailures, remote, attempts, limits.legacyFailures);
      return sendPage(response, 401, { title: 'We could not sign in to the existing app account', message: 'Check the username and password and try again.' });
    }
    legacyFailures.delete(remote);
    const id = random();
    setBounded(legacySessions, id, { localUserId: 'legacy-pilot', expires: Date.now() + 300000 }, limits.legacySessions);
    return redirect(response, activePending ? '/account-choice' : '/', [cookie(legacyName, id, 300)]);
  }

  if (((path.pathname === '/login' || path.pathname === '/register') && request.method === 'GET') ||
      (path.pathname === '/connect' && request.method === 'POST')) {
    if (path.pathname === '/register' && !registrationEnabled) {
      return sendPage(response, 404, {
        title: 'New AccessLobby accounts are not open here yet',
        message: 'You can still sign in with an existing AccessLobby account.',
        content: '<div class="actions"><a class="button button-primary" href="/login">Sign in</a><a class="button" href="/">Return home</a></div>',
      });
    }
    if (path.pathname === '/connect' && request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Please use the form on this app to continue.' });
    if (path.pathname === '/connect' && !activeLegacy) return sendPage(response, 401, { title: 'Sign in to your existing app account first', message: 'This confirms which older account should be connected.' });
    const doc = await discover();
    const id = random(), state = random(), nonce = random(), verifier = random();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const intent = path.pathname === '/connect' ? 'link' : path.pathname === '/register' ? 'join' : 'login';
    setBounded(flows, id, { state, nonce, verifier, intent, localUserId: activeLegacy?.localUserId,
      legacySessionId: intent === 'link' ? jar[legacyName] : undefined, startedAt: Math.floor(Date.now() / 1000),
      expires: Date.now() + 300000 }, limits.flows);
    const authorization = new URL(doc.authorization_endpoint);
    for (const [name, value] of Object.entries({ client_id: clientId, redirect_uri: callback, response_type: 'code',
      scope: 'openid profile email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256' })) {
      authorization.searchParams.set(name, value);
    }
    if (path.pathname === '/register') authorization.searchParams.set('prompt', 'create');
    if (path.pathname === '/connect') {
      authorization.searchParams.set('prompt', 'login');
      authorization.searchParams.set('max_age', '0');
    }
    return redirect(response, authorization.href, [cookie(flowName, id, 300)]);
  }

  if (path.pathname === '/callback' && request.method === 'GET') {
    // Every refusal below is thrown as a SignInFailure, logged once with a fixed
    // reason and shown as a page matching its cause. Nothing is stored locally
    // before the final redirect, so a refusal creates no account or session.
    trace.callbackStage = 'state_validation';
    const pendingFlow = flows.get(jar[flowName]);
    flows.delete(jar[flowName]);
    if (!pendingFlow || pendingFlow.expires < Date.now() ||
        path.searchParams.getAll('state').length !== 1 || path.searchParams.getAll('code').length !== 1 ||
        path.searchParams.get('state') !== pendingFlow.state ||
        !path.searchParams.get('code') || path.searchParams.has('error')) {
      const authorizationError = path.searchParams.getAll('error').length === 1 ? path.searchParams.get('error') : undefined;
      throw new SignInFailure('invalid_callback', authorizationError ? 'authorization_error' : 'callback_state_invalid',
        { upstreamError: authorizationError });
    }
    const attempt = { flowId: jar[flowName], logouts: [], closed: false, cancelled: false };
    callbackAttempts.add(attempt);
    const finishAttempt = () => { attempt.closed = true; callbackAttempts.delete(attempt); };
    response.once('finish', finishAttempt);
    response.once('close', finishAttempt);
    const apiHeaders = accessToken => ({ authorization: `Bearer ${accessToken}`, 'x-request-id': trace.requestId });
    // Entry refusals keep the API's exact status/code; an unconfirmed check stays 503.
    const requireEntry = async accessToken => {
      try { await loadAppEntry(api, { accessToken }, clientId, fetch, { requestId: trace.requestId }); }
      catch (error) {
        if (error instanceof AppEntryError && error.httpStatus !== undefined && error.httpStatus < 500) {
          const refusal = classifyApiRefusal(error.httpStatus, error.code);
          if (refusal.outcome !== 'configuration') throw refusal;
          // Any other 403 still denies entry; it never falls through to a receipt.
          if (error.httpStatus === 403) throw new SignInFailure('access_denied', 'api_unexpected_refusal');
        }
        throw new SignInFailure('entry_unavailable', 'entry_check_unavailable');
      }
    };
    trace.callbackStage = 'discovery';
    const doc = await discover();
    trace.callbackStage = 'token_exchange';
    const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback,
      code: path.searchParams.get('code'), code_verifier: pendingFlow.verifier });
    const tokenResponse = await fetch(doc.token_endpoint, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000) });
    const tokenReceivedAt = Date.now();
    if (!tokenResponse.ok) throw await tokenRefusal(tokenResponse);
    const tokens = await tokenResponse.json();
    if (!tokens.id_token || !tokens.access_token) throw new SignInFailure('configuration', 'token_response_incomplete');
    trace.callbackStage = 'id_token_validation';
    const jwks = issuerKeys(doc);
    const { payload: identity } = await jwtVerify(tokens.id_token, jwks,
      { issuer, audience: clientId, algorithms: ['RS256'], clockTolerance: 5, requiredClaims: ['sub', 'exp', 'iat', 'nonce'] });
    // Additional ID-token audiences have not been configured as trusted here.
    const identityAudiences = Array.isArray(identity.aud) ? identity.aud : [identity.aud];
    if (!identityAudiences.every(audience => audience === clientId) ||
        (identity.azp !== undefined && identity.azp !== clientId) ||
        identity.nonce !== pendingFlow.nonce || typeof identity.sub !== 'string' || !identity.sub ||
        !Number.isSafeInteger(identity.iat) || identity.iat < 0 || identity.iat > Math.floor(Date.now() / 1000) + 5 || typeof identity.sid !== 'string' || !identity.sid ||
        !Number.isSafeInteger(identity.exp) || identity.exp * 1000 <= Date.now()) throw new SignInFailure('invalid_callback', 'id_token_rejected');
    if (pendingFlow.intent === 'link' && (!Number.isSafeInteger(identity.auth_time) ||
        identity.auth_time < pendingFlow.startedAt - 5 || identity.auth_time > Math.floor(Date.now() / 1000) + 5)) {
      throw new SignInFailure('invalid_callback', 'fresh_authentication_required');
    }
    trace.callbackStage = 'access_token_validation';
    const { payload: access } = await jwtVerify(tokens.access_token, jwks,
      { issuer, audience: 'accesslobby-api', algorithms: ['RS256'], clockTolerance: 5 });
    if (access.azp !== clientId || access.sub !== identity.sub ||
        (access.iat !== undefined && (!Number.isSafeInteger(access.iat) || access.iat < 0 || access.iat > Math.floor(Date.now() / 1000) + 5)) ||
        !Number.isSafeInteger(access.exp) || access.exp * 1000 <= Date.now() ||
        (access.sid !== undefined && access.sid !== identity.sid)) throw new SignInFailure('invalid_callback', 'access_token_rejected');
    // Receipt issuance also enforces admission. With APP_ENTRY_REQUIRED=true,
    // check it explicitly first so a person without entry is refused before any
    // receipt. Keep the check below too: entry may end while identity work runs.
    trace.callbackStage = 'entry_preflight';
    if (entryRequired) await requireEntry(tokens.access_token);
    trace.callbackStage = 'identity_resolution';
    const requestedAt = Date.now();
    const personResponse = await fetch(`${api}/v1/me`, {
      redirect: 'error',
      headers: { ...apiHeaders(tokens.access_token), 'x-accesslobby-session-receipt': '1' }, signal: AbortSignal.timeout(5000),
    });
    if (!personResponse.ok) {
      const refusal = await apiRefusal(personResponse);
      // A refused receipt means the API would not admit this person/app session.
      // One self-scoped entry read names the precise cause for the log and page;
      // it never retries identity without a receipt and grants nothing.
      if (refusal.reason === 'receipt_refused') {
        try { await loadAppEntry(api, { accessToken: tokens.access_token }, clientId, fetch, { requestId: trace.requestId }); }
        catch (error) {
          const precise = error instanceof AppEntryError && error.httpStatus !== undefined && error.httpStatus < 500
            ? classifyApiRefusal(error.httpStatus, error.code) : null;
          if (precise && ['access_denied', 'session_ended'].includes(precise.outcome)) throw precise;
        }
      }
      throw refusal;
    }
    let result;
    try { result = await personResponse.json(); }
    catch { throw new SignInFailure('unavailable', 'upstream_invalid_response'); }
    if (result.contract !== 'accesslobby.identity.v0.1' || !result.person?.id || result.person.status !== 'active') {
      throw new SignInFailure('unavailable', 'upstream_invalid_response');
    }
    trace.callbackStage = 'receipt_validation';
    let peerSession;
    try { peerSession = negotiatePeerSession(result, access.exp, requestedAt); }
    catch (error) {
      if (error instanceof InvalidSessionReceipt) throw new SignInFailure('unavailable', 'upstream_invalid_response');
      throw error;
    }
    if (peerSession && (typeof access.sid !== 'string' || !access.sid || access.sid !== identity.sid)) {
      throw new SignInFailure('configuration', 'access_token_session_missing');
    }
    // Token/JWKS/API work consumes the response's lifetime; neither a legacy
    // identity reply nor account choice may extend the signed access expiry.
    const localExpires = Math.min(tokenReceivedAt + Math.min(3600, tokens.expires_in || 3600) * 1000, access.exp * 1000);
    const authenticated = {
      personId: result.person.id,
      issuer,
      subject: identity.sub,
      sid: identity.sid,
      expires: peerSession ? Math.min(localExpires, identity.exp * 1000, access.exp * 1000, peerSession.expiresAt * 1000) : localExpires,
      accessToken: tokens.access_token,
      ...(peerSession ? { peerSession } : {}),
    };
    trace.callbackStage = 'entry_completion';
    if (entryRequired) await requireEntry(tokens.access_token);
    trace.callbackStage = 'authentication_completion';
    if (!Number.isFinite(authenticated.expires) || authenticated.expires <= Date.now()) throw new SignInFailure('session_ended', 'authentication_expired');
    if (attempt.closed) return;
    if (attempt.cancelled || attempt.logouts.some(logout => matchesLogout(authenticated, logout))) {
      throw new SignInFailure('session_ended', 'signed_out_during_sign_in');
    }
    trace.callbackStage = 'local_mapping';
    let localUserId;
    if (pendingFlow.intent === 'link') {
      const stillLegacy = legacySessions.get(jar[legacyName]);
      if (jar[legacyName] !== pendingFlow.legacySessionId || !stillLegacy || stillLegacy.expires <= Date.now() ||
          stillLegacy.localUserId !== pendingFlow.localUserId) {
        return sendPage(response, 401, { title: 'The existing-account sign-in expired', message: 'Return to the app and start the connection again.' });
      }
      try { localUserId = links.link(issuer, identity.sub, result.person.id, stillLegacy.localUserId); }
      catch { return sendPage(response, 409, { title: 'This account needs review', message: 'The app found a conflicting account link and did not change anything.' }); }
    } else if (pendingFlow.intent === 'join') {
      localUserId = links.join(issuer, identity.sub, result.person.id);
    } else {
      localUserId = links.find(issuer, identity.sub, result.person.id);
      if (!localUserId) {
        const pendingId = random();
        pendingAccounts.delete(jar[pendingName]);
        setBounded(pendingAccounts, pendingId, { ...authenticated,
          setupExpires: Math.min(authenticated.expires, Date.now() + 300000) }, limits.pendingAccounts);
        return redirect(response, '/account-choice', [cookie(pendingName, pendingId, 300)]);
      }
    }
    pendingAccounts.delete(jar[pendingName]);
    const sessionId = createConsumerSession(authenticated, localUserId);
    // Consume captured server handles without deleting cookies that another
    // sign-in may have replaced while this callback awaited its dependencies.
    return redirect(response, '/', [cookie(sessionName, sessionId, 3600)]);
  }

  if (path.pathname === '/account-choice' && request.method === 'GET') {
    if (!activePending) {
      pendingAccounts.delete(jar[pendingName]);
      return sendPage(response, 401, {
        title: 'Start sign-in again',
        message: 'The temporary account setup window has expired.',
        content: '<div class="actions"><a class="button button-primary" href="/login">Sign in</a><a class="button" href="/">Return home</a></div>',
      });
    }
    if (!await checkSession(response, pendingAccounts, jar[pendingName], activePending)) return;
    const existingAccount = activeLegacy
      ? '<form method="post" action="/connect"><button type="submit">Connect the signed-in existing account</button></form>'
      : process.env.LEGACY_TEST_PASSWORD_SCRYPT
        ? `<form class="legacy-form" method="post" action="/legacy-login">
            <h2>Connect an existing app account</h2>
            <p class="muted">First confirm the username and password used by this app before AccessLobby was added.</p>
            <label>Username<input name="username" autocomplete="username" required></label>
            <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
            <button type="submit">Sign in to the existing app account</button>
          </form>`
        : '<p class="muted">This reference deployment has no older account system configured.</p>';
    return sendPage(response, 200, {
      title: 'Finish setting up this app',
      eyebrow: 'AccessLobby sign-in complete',
      heading: 'You are signed into AccessLobby',
      message: 'This app does not yet have a local account linked to your AccessLobby identity. Choose what should happen next.',
      content: `<div class="stack">
          <div class="panel">
            <h2>Create an account for this app</h2>
            <p>This creates only this app&apos;s local account and connects it to your AccessLobby identity.</p>
            <form method="post" action="/join"><button class="button-primary" type="submit">Create my account for this app</button></form>
          </div>
          ${notesMode ? '' : `<div class="panel">${existingAccount}</div>`}
          <form method="post" action="/logout-accesslobby"><button class="button-danger" type="submit">Sign out of AccessLobby</button></form>
        </div>`,
    });
  }

  if (path.pathname === '/join' && request.method === 'POST') {
    if (request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Please use the form on this app to continue.' });
    if (!activePending) return sendPage(response, 401, { title: 'Account setup expired', message: 'Sign in again to continue.' });
    if (!await checkSession(response, pendingAccounts, jar[pendingName], activePending)) return;
    if (!await checkAppEntry(response, activePending)) return;
    if (!await checkSession(response, pendingAccounts, jar[pendingName], activePending)) return;
    let localUserId;
    try { localUserId = links.join(activePending.issuer, activePending.subject, activePending.personId); }
    catch { return sendPage(response, 409, { title: 'This app account already exists', message: 'Return home and sign in again.' }); }
    pendingAccounts.delete(jar[pendingName]);
    const sessionId = createConsumerSession(activePending, localUserId);
    return redirect(response, '/', [cookie(sessionName, sessionId, 3600)]);
  }

  if (path.pathname === '/logout-accesslobby' && request.method === 'POST') {
    if (request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Please use the sign-out button on this app.' });
    const current = sessions.get(jar[sessionName]) ?? pendingAccounts.get(jar[pendingName]);
    sessions.delete(jar[sessionName]);
    pendingAccounts.delete(jar[pendingName]);
    flows.delete(jar[flowName]);
    for (const attempt of callbackAttempts) {
      if (attempt.flowId === jar[flowName]) attempt.cancelled = true;
    }
    let destination = '/';
    try { destination = await sharedLogoutDestination(current); }
    catch { destination = '/?error=shared_logout_unavailable'; }
    // Only captured server-side handles are ended. A late cookie deletion
    // could erase a newer callback, pending account or sign-in flow.
    return redirect(response, destination);
  }

  if (path.pathname === '/logout' && request.method === 'POST') {
    if (request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Please use the sign-out button on this app.' });
    const fields = await formBody(request);
    if (!fields) return sendPage(response, 413, { title: 'Form too large', message: 'Please return and try again.' });
    const scope = fields.get('scope');
    if (scope !== 'current' && scope !== 'all') return sendPage(response, 400, { title: 'Choose how to sign out', message: 'Select either this app only or AccessLobby and supported apps.' });
    const current = sessions.get(jar[sessionName]);
    sessions.delete(jar[sessionName]);
    let destination = '/';
    if (scope === 'all') {
      try { destination = await sharedLogoutDestination(current); }
      catch { destination = '/?error=shared_logout_unavailable'; }
    }
    return redirect(response, destination);
  }

  if (path.pathname === '/backchannel-logout' && request.method === 'POST') {
    if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return send(response, 415, 'Expected form data');
    }
    const fields = await formBody(request, 16384);
    if (!fields) return send(response, 413, 'Form too large');
    const token = fields.get('logout_token');
    if (!token) return send(response, 400, 'Missing logout token');
    try {
      const doc = await discover();
      const event = await verifyLogoutToken(token, issuerKeys(doc), issuer, clientId);
      const now = Date.now();
      for (const [jti, until] of processedLogoutTokens) if (until < now) processedLogoutTokens.delete(jti);
      if (processedLogoutTokens.has(event.jti)) return send(response, 400, 'Replay rejected');
      processedLogoutTokens.set(event.jti, event.replayUntil);
      // An in-flight callback may not have published its local entry yet.
      for (const attempt of callbackAttempts) attempt.logouts.push(event);
      removeSessions(sessions, event);
      removeSessions(pendingAccounts, event);
      return send(response, 200, 'OK');
    } catch { return send(response, 400, 'Invalid logout token'); }
  }

  const session = sessions.get(jar[sessionName]);
  const active = session && session.expires > Date.now() ? session : null;
  if (session && !active && sessions.get(jar[sessionName]) === session) sessions.delete(jar[sessionName]);
  if (active && !await checkSession(response, sessions, jar[sessionName], active)) return;
  if (notesMode && (path.pathname === '/notes' || path.pathname.startsWith('/notes/'))) {
    if (!active) return sendPage(response, 401, { title: 'Sign in required', message: 'Sign in to open your notes.',
      content: '<div class="actions"><a class="button button-primary" href="/login">Sign in with AccessLobby</a><a class="button" href="/">Return home</a></div>' });
    const match = /^\/notes(?:\/([a-f0-9-]{36})(\/delete)?)?$/.exec(path.pathname);
    if (!match) return sendPage(response, 404, { title: 'Note not found', message: 'This note is not available.' });
    if (!['GET', 'POST'].includes(request.method) || (match[2] && request.method !== 'POST')) {
      return sendPage(response, 405, { title: 'Request rejected', message: 'Use the note forms to save or delete a note.' }, { allow: match[2] ? 'POST' : 'GET, POST' });
    }
    if (request.method === 'POST' && request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Use the form on Enben to save your note.' });
    if (!await checkAppEntry(response, active)) return;
    if (!await checkSession(response, sessions, jar[sessionName], active)) return;
    try {
      if (request.method === 'GET') return sendPage(response, 200, match[1]
        ? { title: 'Edit note', content: noteEditor(notes.get(active.localUserId, match[1])) }
        : { title: 'Your notes', message: 'A simple place to try AccessLobby sign-in with your own private notes.', content: notesList(notes.list(active.localUserId)) });
      if (match[2]) { notes.delete(active.localUserId, match[1]); return redirect(response, '/notes'); }
      if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return sendPage(response, 415, { title: 'Request rejected', message: 'Use the note form to save your note.' });
      const fields = await formBody(request, 131072);
      if (!fields) return sendPage(response, 413, { title: 'Note too large', message: 'Please use a smaller note.' });
      // A slow request body can outlive the admission checked at route entry.
      if (!await checkAppEntry(response, active)) return;
      if (!await checkSession(response, sessions, jar[sessionName], active)) return;
      if (fields.getAll('title').length !== 1 || fields.getAll('body').length !== 1) throw new NoteError(400, 'Use the title and note fields to save your note.');
      if (match[1]) notes.update(active.localUserId, match[1], fields.get('title'), fields.get('body'));
      else notes.create(active.localUserId, fields.get('title'), fields.get('body'));
      return redirect(response, '/notes');
    } catch (error) {
      if (!(error instanceof NoteError)) throw error;
      return sendPage(response, error.status, { title: error.status === 404 ? 'Note not found' : 'Note not saved', message: error.message,
        content: '<div class="actions"><a class="button" href="/notes">Return to your notes</a></div>' });
    }
  }
  if (path.pathname === '/context' && request.method === 'POST') {
    if (!active) return sendPage(response, 401, { title: 'Sign in required', message: 'Sign in before choosing a context.' });
    if (request.headers.origin !== origin) return sendPage(response, 403, { title: 'Request rejected', message: 'Please use the form on this app to continue.' });
    const fields = await formBody(request);
    if (!fields) return sendPage(response, 413, { title: 'Form too large', message: 'Please return and try again.' });
    if (!await checkSession(response, sessions, jar[sessionName], active)) return;
    const selection = fields.get('organizationId');
    if (selection === 'personal') {
      active.selectedOrganizationId = null;
      return redirect(response, '/');
    }
    let organizations;
    try { organizations = await loadMemberships(api, active); }
    catch { return sendPage(response, 503, {
      title: 'Membership check unavailable',
      message: 'The organization context could not be checked. Please try again later.',
    }); }
    if (!await checkSession(response, sessions, jar[sessionName], active)) return;
    if (!organizations.some(org => org.id === selection)) return sendPage(response, 403, {
      title: 'Organization membership unavailable',
      message: 'You cannot use this organization context. Return home to choose an active membership.',
    });
    active.selectedOrganizationId = selection;
    return redirect(response, '/');
  }
  if (path.pathname === '/private') {
    if (!active) return sendPage(response, 401, {
      title: 'Sign in required',
      message: 'Sign in before opening this protected page.',
      content: '<div class="actions"><a class="button button-primary" href="/login">Sign in</a><a class="button" href="/">Return home</a></div>',
    });
    if (!await checkAppEntry(response, active)) return;
    if (!await checkSession(response, sessions, jar[sessionName], active)) return;
    if (!mayViewPrivate(active.personId, grants)) return sendPage(response, 403, {
      title: 'This app has not given you access',
      message: 'AccessLobby confirmed who you are, but this app still controls access to this protected resource.',
      content: '<div class="actions"><a class="button" href="/">Return home</a></div>',
    });
    if (active.selectedOrganizationId) {
      let organizations;
      try { organizations = await loadMemberships(api, active); }
      catch { return sendPage(response, 503, { title: 'Membership check unavailable', message: 'Return to the app and try again later, or choose your personal context.' }); }
      if (!await checkAppEntry(response, active)) return;
      if (!await checkSession(response, sessions, jar[sessionName], active)) return;
      if (!selectedMembership(active, organizations)) return sendPage(response, 403, {
        title: 'Organization membership ended',
        message: 'This organization context is no longer active. Return home and choose your personal context.',
      });
    }
    return sendPage(response, 200, {
      title: 'Protected resource',
      message: 'This app granted access to its protected resource. Its local grant is independent of the selected AccessLobby context.',
    });
  }

  if (path.pathname !== '/') return sendPage(response, 404, {
    title: 'Page not found',
    message: 'The page you requested does not exist in this reference app.',
    content: '<div class="actions"><a class="button button-primary" href="/">Return home</a></div>',
  });

  const notice = path.searchParams.get('error') === 'shared_logout_unavailable'
    ? '<div class="panel panel-warning" role="alert"><strong>You are signed out of this app.</strong><p>We could not also end the shared AccessLobby session. Try again later.</p></div>'
    : '';

  if (notesMode) {
    if (request.method !== 'GET') return sendPage(response, 405, { title: 'Request rejected', message: 'Use the app forms to continue.' }, { allow: 'GET' });
    if (active) return redirect(response, '/notes');
    return sendPage(response, 200, { title: 'Enben Notes', heading: 'A little room for your notes.',
      message: 'Try a simple notes app with AccessLobby sign-in. Your app account keeps your notes separate from everyone else.',
      content: `${notice}${testNotesNotice}<div class="actions"><a class="button button-primary" href="${activePending ? '/account-choice' : '/login'}">${activePending ? 'Finish setting up Enben' : 'Sign in with AccessLobby'}</a></div>` });
  }

  if (active) {
    let organizations;
    try { organizations = await loadMemberships(api, active); }
    catch { organizations = null; }
    if (!await checkSession(response, sessions, jar[sessionName], active)) return;
    const selected = organizations && selectedMembership(active, organizations);
    const contextChoices = organizations === null
      ? '<p class="muted">Organization memberships are unavailable right now. You can still choose your personal context.</p>'
      : `<p class="muted">${active.selectedOrganizationId && !selected ? 'The selected organization membership has ended. Choose your personal context.' : 'Choose which membership to display in this app.'}</p>
         `;
    const contextForm = `<form method="post" action="/context" class="actions">
      <button name="organizationId" value="personal" type="submit">For yourself${!active.selectedOrganizationId ? ' (selected)' : ''}</button>
      ${organizations?.map(org => `<button name="organizationId" value="${html(org.id)}" type="submit">${html(org.name)} (${html(org.role)})${selected?.id === org.id ? ' — selected' : ''}</button>`).join('') || ''}
    </form>`;
    return sendPage(response, 200, {
      title: 'Reference app account',
      eyebrow: 'Signed in',
      heading: 'You are signed into the reference app',
      message: 'AccessLobby confirmed your identity. This app created or connected its own local account and still controls its own information and permissions.',
      content: `${notice}
        <div class="panel identifier-list">
          <div class="identifier-row">
            <p><strong>AccessLobby ID</strong><br><span class="code">${html(active.personId)}</span></p>
            <button class="copy-button" type="button" data-copy="${html(active.personId)}">Copy ID</button>
          </div>
          <div class="identifier-row">
            <p><strong>Reference App Account ID</strong><br><span class="code">${html(active.localUserId)}</span></p>
            <button class="copy-button" type="button" data-copy="${html(active.localUserId)}">Copy ID</button>
          </div>
          <p class="identifier-note">Your AccessLobby ID identifies you across supported apps. This app keeps a separate local account for its own data and permissions.</p>
        </div>
        <div class="panel"><h2>Display context</h2>${contextChoices}${contextForm}<p class="muted">Your membership identifies a relationship with an organization. This app still decides who can enter and what they can do.</p></div>
        <div class="actions"><a class="button" href="/private">Open protected test page</a></div>
        <h2>How would you like to sign out?</h2>
        <p class="muted">Signing out of this app keeps the shared AccessLobby session active. Signing out of AccessLobby and supported apps ends the shared sign-in session, but an app may retain a separate local session until it processes the sign-out.</p>
        <form method="post" action="/logout" class="actions"><button name="scope" value="current">Sign out of this app</button><button class="button-primary" name="scope" value="all">Sign out of AccessLobby and supported apps</button></form>`,
    });
  }

  const pendingPrompt = activePending
    ? '<div class="panel"><strong>Account setup is waiting.</strong><p>You already completed AccessLobby sign-in. Finish connecting this app.</p><a class="button button-primary" href="/account-choice">Continue setup</a></div>'
    : '';
  const registerAction = registrationEnabled
    ? '<a class="button" href="/register">Create an AccessLobby account</a>'
    : '';
  const legacyForm = process.env.LEGACY_TEST_PASSWORD_SCRYPT
    ? `<div class="panel"><form class="legacy-form" method="post" action="/legacy-login"><h2>Connect an existing app account</h2><label>Username<input name="username" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button type="submit">Sign in to the existing app account</button></form></div>`
    : '';
  return sendPage(response, 200, {
    title: 'AccessLobby reference app',
    heading: 'Sign in to the reference app',
    message: 'This small app demonstrates how another product can use AccessLobby for identity and sign-in while keeping its own local account, information and permissions.',
    content: `${notice}${pendingPrompt}
      <div class="actions"><a class="button button-primary" href="/login">Sign in with AccessLobby</a>${registerAction}</div>
      ${!registrationEnabled ? '<p class="muted">New AccessLobby registration is not enabled in this environment.</p>' : ''}
      ${legacyForm}
      <form method="post" action="/logout-accesslobby" class="actions"><button class="button-danger" type="submit">Sign out of AccessLobby</button></form>`,
  });
}

http.createServer((request, response) => {
  const requestId = traceRequest(request, response);
  // This object is private to the request. Only fixed source stages enter it;
  // upstream errors, URLs, callback fields and credentials never become labels.
  const trace = { requestId };
  return handle(request, response, trace).catch(error => {
    const kind = error instanceof Error ? error.name : 'Error';
    if (trace.callbackStage) {
      // Keep logged errors categorical; callback query strings can contain OIDC codes.
      const failure = classifyCallbackError(error, trace.callbackStage);
      const log = failure.outcome === 'unavailable' || failure.outcome === 'configuration' ? console.error : console.warn;
      log(JSON.stringify({ event: 'consumer.failure', requestId, kind, callbackStage: trace.callbackStage,
        outcome: failure.outcome, reason: failure.reason, status: failure.status,
        ...(failure.upstreamError ? { upstreamError: failure.upstreamError } : {}) }));
      if (response.headersSent) return response.destroy();
      return sendPage(response, failure.status, failurePage(failure, { requestId, appsUrl }),
        failure.retryAfter ? { 'retry-after': String(failure.retryAfter) } : {});
    }
    console.error(JSON.stringify({ event: 'consumer.failure', requestId, kind }));
    if (response.headersSent) return response.destroy();
    sendPage(response, 502, {
      title: 'The sign-in service is temporarily unavailable',
      message: 'No account changes were made. Please return home and try again.',
      content: '<div class="actions"><a class="button button-primary" href="/">Return home</a></div>',
    });
  });
}).listen(port);
