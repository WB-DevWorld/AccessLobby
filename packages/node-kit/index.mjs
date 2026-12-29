/**
 * AccessLobby sign-in for a server that speaks Web Request and Response
 * (DEV-005). It keeps no tokens: after the checks, the browser holds one
 * encrypted, HttpOnly cookie with the person's ID and the session receipt.
 */
import { EncryptJWT, SignJWT, calculateJwkThumbprint, createRemoteJWKSet, customFetch, errors, exportJWK, importPKCS8, jwtDecrypt, jwtVerify } from 'jose';

const encoder = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** As long as the link in AccessLobby's confirmation email works: a new person leaves to open it and comes back here. */
const flowSeconds = 1800;
/** How long someone may look at "connect these two accounts?" before saying yes. */
const connectSeconds = 600;
const maximumCheckSeconds = 30, maximumGraceSeconds = 90, retryMs = 15_000, cookieLimit = 4000;
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const digest = async value => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const choiceStates = ['not_chosen', 'chosen', 'none', 'ended'], roles = ['owner', 'administrator', 'member'], typeStatuses = ['self_described', 'pending', 'verified', 'rejected'];
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** What to tell the person, by cause. `kind` separates "no access" from "try again". */
const outcomes = {
  denied: { status: 403, title: 'You do not have access yet', message: 'You are signed in to AccessLobby, but this app has not let you in. Ask the people who run it.' },
  suspended: { status: 403, title: 'Your AccessLobby account is suspended', message: 'You cannot sign in to this app for now. Contact AccessLobby support.' },
  signup_closed: { status: 403, title: 'This app is not taking new members', message: 'You are signed in to AccessLobby, but sign-up for this app is closed.' },
  ended: { status: 401, title: 'Your sign-in ended', message: 'It ended before we could finish. Please sign in again.' },
  expired: { status: 400, title: 'This sign-in took too long', message: 'It was already finished, or it was open too long. Please sign in again.' },
  cancelled: { status: 400, title: 'Sign-in was not finished', message: 'Nothing was changed. You can try again.' },
  not_fresh: { status: 400, title: 'Please sign in once more', message: 'This page needs you to enter your password or use your passkey again. Go back and try once more.' },
  already_connected: { status: 409, title: 'That account is already connected', message: 'One of these two accounts is connected to a different one. Nothing was changed. Sign in with the other account, or ask the people who run this app.' },
  busy: { status: 429, title: 'Too many tries', message: 'Please wait a minute, then try again.' },
  unavailable: { status: 503, title: 'Sign-in is not available right now', message: 'We could not reach the sign-in service. This does not affect your access. Please try again soon.' },
  signed_in_elsewhere: { status: 503, title: 'You are signed out of this app only', message: 'We could not reach AccessLobby, so other apps in this browser may still be signed in. Open AccessLobby and sign out there.' },
  setup: { status: 500, title: 'This app’s sign-in is not set up correctly', message: 'Please tell the people who run this app.' },
};
const refusals = {
  application_entry_denied: 'denied', application_unavailable: 'setup', application_signup_closed: 'signup_closed', identity_suspended: 'suspended',
  invalid_peer_session: 'denied', unauthorized: 'setup', session_ended: 'ended', missing_session: 'setup',
  session_receipt_limit: 'busy', request_budget_exceeded: 'busy', session_receipt_unavailable: 'setup',
};

export class SignInError extends Error {
  /** `kind` is one of the outcomes above; `code` is a fixed reason that is safe to log. */
  constructor(kind, code, requestId) {
    super(`Sign-in ${kind}: ${code}`);
    this.name = 'SignInError'; this.kind = kind; this.code = code; this.status = outcomes[kind].status;
    this.title = outcomes[kind].title; this.detail = outcomes[kind].message;
    if (requestId) this.requestId = requestId;
  }
}

/** Only a path on this app. Anything else could send the person to another site. */
export function localPath(value) {
  if (typeof value !== 'string' || value.length > 1000 || !/^\/(?![/\\])[^\\\x00-\x20\x7f]*$/.test(value)) return '/';
  const url = new URL(value, 'https://app.invalid');
  // Resolving can itself make a second slash: "/..//other.example" becomes "//other.example".
  return url.origin === 'https://app.invalid' && !url.pathname.startsWith('//') ? url.pathname + url.search + url.hash : '/';
}

function address(value, name, originOnly = false) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError(`AccessLobby: ${name} must be a full address`); }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash ||
      (originOnly && url.pathname !== '/')) throw new TypeError(`AccessLobby: ${name} must be an https address${originOnly ? ' with no path' : ''}`);
  return originOnly ? url.origin : value.replace(/\/$/, '');
}

async function readJson(response) {
  const text = await response.text();
  if (text.length > 16_384) throw new Error('Reply too large');
  return JSON.parse(text);
}

const readCookie = (header, name) => {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
};

export function createAccessLobby(options) {
  const { clientId, cookieSecret, privateKey, onSignIn, fetch: fetcher = (...input) => fetch(...input), now = Date.now } = options;
  const issuer = address(options.issuer, 'issuer'), api = address(options.api, 'api', true), origin = address(options.origin, 'origin', true);
  const website = options.organization ? address(options.website, 'website', true) : null;
  const callbackPath = options.callbackPath ?? '/auth/callback', signedOutPath = localPath(options.signedOutPath ?? '/');
  if (!/^[a-z0-9_-]{1,80}$/.test(clientId ?? '')) throw new TypeError('AccessLobby: clientId is missing or malformed');
  if (typeof cookieSecret !== 'string' || cookieSecret.length < 32) throw new TypeError('AccessLobby: cookieSecret must be a random value of at least 32 characters');
  if (localPath(callbackPath) !== callbackPath) throw new TypeError('AccessLobby: callbackPath must be a path');
  // Several apps can share one host name. Each then needs its own cookie name, and a path keeps its cookies to its own pages.
  const cookieName = options.cookieName ?? 'al', cookiePath = options.cookiePath ?? '/';
  if (typeof cookieName !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(cookieName)) throw new TypeError('AccessLobby: cookieName must be 1 to 40 of a-z, 0-9, _ and -');
  if (typeof cookiePath !== 'string' || !/^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/.test(cookiePath) || localPath(cookiePath) !== cookiePath) throw new TypeError('AccessLobby: cookiePath must be a path without a slash at the end');
  if (cookiePath !== '/' && !callbackPath.startsWith(`${cookiePath}/`)) throw new TypeError('AccessLobby: callbackPath must be inside cookiePath');
  // Browsers accept the stricter __Host- name only for the whole host.
  const secure = origin.startsWith('https:'), prefix = !secure ? '' : cookiePath === '/' ? '__Host-' : '__Secure-';
  const sessionCookie = `${prefix}${cookieName}-session`, flowCookie = `${prefix}${cookieName}-flow`, connectCookie = `${prefix}${cookieName}-connect`, redirectUri = origin + callbackPath;

  // ---- Encrypted cookies. Each kind has its own audience, so one can never stand in for the other. ----
  let sealingKey;
  const seal = async (kind, claims, expiresAt) => new EncryptJWT(claims).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuer(clientId).setAudience(kind)
    .setExpirationTime(expiresAt).encrypt(await key());
  const key = () => sealingKey ??= crypto.subtle.digest('SHA-256', encoder.encode(`accesslobby-node-kit:${cookieSecret}`)).then(bytes => new Uint8Array(bytes));
  const open = async (kind, value) => {
    if (!value || value.length > cookieLimit) return null;
    try {
      return (await jwtDecrypt(value, await key(), { issuer: clientId, audience: kind, currentDate: new Date(now()), keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'] })).payload;
    } catch { return null; }
  };
  const sealed = async (kind, claims, expiresAt) => {
    const value = await seal(kind, claims, expiresAt);
    if (value.length > cookieLimit) throw new SignInError('setup', 'session_data_too_large');
    return value;
  };
  const started = async (claims, until) => cookie(sessionCookie, await sealed('session', claims, until), Math.max(1, until - Math.floor(now() / 1000)));
  const cookie = (name, value, maxAge) => `${name}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const redirect = (location, cookies = []) => {
    const headers = new Headers({ location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    for (const item of cookies) headers.append('set-cookie', item);
    return new Response(null, { status: 303, headers });
  };

  // ---- The issuer ----
  let discovered;
  const discover = async () => {
    if (discovered && discovered.until > now()) return discovered.value;
    let document;
    try {
      const response = await fetcher(`${issuer}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('Discovery refused');
      document = await readJson(response);
    } catch { throw new SignInError('unavailable', 'issuer_unavailable'); }
    const endpoints = ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'end_session_endpoint'];
    if (document?.issuer !== issuer || endpoints.some(name => !URL.canParse(document[name]) || new URL(document[name]).origin !== new URL(issuer).origin)) {
      throw new SignInError('setup', 'issuer_mismatch');
    }
    const keys = discovered?.value.jwks_uri === document.jwks_uri ? discovered.value.keys
      : createRemoteJWKSet(new URL(document.jwks_uri), { timeoutDuration: 5000, [customFetch]: fetcher });
    discovered = { until: now() + 300_000, value: { ...document, keys } };
    return discovered.value;
  };

  let signer;
  /** Proves this is the app (private_key_jwt). The key ID is the one developer tools shows. */
  const clientProof = async () => {
    if (!privateKey) return {};
    signer ??= (async () => {
      for (const alg of ['ES256', 'RS256']) {
        try {
          const imported = await importPKCS8(privateKey, alg, { extractable: true }), { kty, crv, x, y, n, e } = await exportJWK(imported);
          return { alg, key: await importPKCS8(privateKey, alg), kid: await calculateJwkThumbprint(kty === 'EC' ? { kty, crv, x, y } : { kty, n, e }) };
        } catch { /* Try the other kind. */ }
      }
      throw new SignInError('setup', 'private_key_unusable');
    })();
    const { alg, key: signingKey, kid } = await signer, at = Math.floor(now() / 1000);
    return { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await new SignJWT({}).setProtectedHeader({ alg, kid }).setIssuer(clientId).setSubject(clientId).setAudience(issuer).setJti(random())
        .setIssuedAt(at).setExpirationTime(at + 60).sign(signingKey) };
  };

  // ---- The API ----
  const ask = async (path, init) => {
    let response, body;
    try {
      response = await fetcher(api + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
      body = await readJson(response);
    } catch { throw new SignInError('unavailable', 'api_unavailable'); }
    if (response.status === 200) return body;
    const code = typeof body?.error === 'string' && /^[a-z_]{1,64}$/.test(body.error) ? body.error : 'unexpected_reply';
    const requestId = typeof body?.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(body.requestId) ? body.requestId : undefined;
    throw new SignInError(response.status >= 500 ? 'unavailable' : Object.hasOwn(refusals, code) ? refusals[code] : response.status === 429 ? 'busy' : 'setup', code, requestId);
  };

  /** The one organization the person chose for this app (ORG-001). It never decides entry, so an outage here does not stop sign-in. */
  const sharedOrganization = async (authorization, personId) => {
    let reply;
    try { reply = await ask('/v1/my-organizations', { headers: { authorization, 'x-accesslobby-memberships-contract': 'accesslobby.memberships.v0.3' } }); }
    catch (error) {
      if (['unavailable', 'busy'].includes(error.kind)) return { state: 'unavailable' };
      throw error;
    }
    const { choice, organizations } = reply, [found] = Array.isArray(organizations) ? organizations : [];
    if (reply.contract !== 'accesslobby.memberships.v0.3' || reply.person?.id !== personId || !choiceStates.includes(choice?.state) ||
        choice.path !== `/apps/connected/${clientId}/organization` || !Array.isArray(organizations) || organizations.length !== (choice.state === 'chosen' ? 1 : 0) ||
        (found && (!uuid.test(found.id ?? '') || typeof found.name !== 'string' || found.name.length < 2 || found.name.length > 120 || !roles.includes(found.role) ||
          !['active', 'suspended'].includes(found.organizationStatus) || !(found.organizationType === null || /^[a-z_]{1,40}$/.test(found.organizationType ?? '')) ||
          !typeStatuses.includes(found.typeStatus)))) throw new SignInError('unavailable', 'organization_malformed');
    return { state: choice.state, chooseUrl: website + choice.path, ...(found ? { id: found.id.toLowerCase(), name: found.name, role: found.role,
      status: found.organizationStatus, type: found.organizationType, typeStatus: found.typeStatus } : {}) };
  };

  /** `fresh` asks for the password or passkey again. A new account is a fresh sign-in by itself. */
  const begin = async (kept, fresh, extra = {}) => {
    const { authorization_endpoint: endpoint } = await discover(), target = new URL(endpoint);
    const flow = { state: random(), nonce: random(), verifier: random(), ...kept, ...(fresh ? { freshFrom: Math.floor(now() / 1000) } : {}) };
    for (const [name, value] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: 'openid profile email', state: flow.state, nonce: flow.nonce,
      code_challenge: await digest(flow.verifier), code_challenge_method: 'S256', ...(fresh ? { prompt: 'login', max_age: '0' } : {}), ...extra })) target.searchParams.set(name, value);
    return redirect(target.href, [cookie(flowCookie, await seal('flow', flow, Math.floor(now() / 1000) + flowSeconds), flowSeconds)]);
  };

  async function exchange(request) {
    const url = new URL(request.url), one = name => url.searchParams.getAll(name).length === 1 ? url.searchParams.get(name) : null;
    const flow = await open('flow', readCookie(request.headers.get('cookie'), flowCookie));
    if (!flow || !one('state') || one('state') !== flow.state) throw new SignInError('expired', 'state_mismatch');
    if (url.searchParams.has('error')) {
      const retry = ['temporarily_unavailable', 'server_error'].includes(one('error'));
      throw new SignInError(retry ? 'unavailable' : 'cancelled', 'authorization_refused');
    }
    if (!one('code') || (url.searchParams.has('iss') && one('iss') !== issuer)) throw new SignInError('expired', 'callback_malformed');
    const { token_endpoint: endpoint, keys } = await discover();
    let response, tokens;
    try {
      response = await fetcher(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), body: new URLSearchParams({ grant_type: 'authorization_code',
        client_id: clientId, code: one('code'), redirect_uri: redirectUri, code_verifier: flow.verifier, ...await clientProof() }) });
      tokens = await readJson(response);
    } catch (error) { throw error instanceof SignInError ? error : new SignInError('unavailable', 'token_unavailable'); }
    if (!response.ok) {
      const refused = ['invalid_client', 'unauthorized_client'].includes(tokens?.error);
      throw new SignInError(response.status >= 500 ? 'unavailable' : refused ? 'setup' : 'expired', refused ? 'client_refused' : 'code_refused');
    }
    let id, access;
    try {
      const rules = { issuer, algorithms: ['RS256'], clockTolerance: 5, currentDate: new Date(now()), requiredClaims: ['sub', 'exp', 'iat'] };
      [id, access] = (await Promise.all([jwtVerify(tokens.id_token, keys, { ...rules, audience: clientId }), jwtVerify(tokens.access_token, keys, { ...rules, audience: 'accesslobby-api' })])).map(item => item.payload);
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || !(error instanceof errors.JOSEError || error instanceof TypeError) || error.code === 'ERR_JOSE_GENERIC') throw new SignInError('unavailable', 'keys_unavailable');
      // A wrong audience means the app is registered or configured wrongly; trying again cannot help.
      const claim = ['aud', 'exp', 'iat', 'iss', 'nbf', 'sub'].find(name => name === error.claim);
      throw new SignInError(claim === 'aud' ? 'setup' : 'expired', claim ? `token_${claim}_invalid` : 'token_invalid');
    }
    if (id.nonce !== flow.nonce || (id.azp !== undefined && id.azp !== clientId) || (Array.isArray(id.aud) && id.aud.length > 1 && id.azp !== clientId) ||
        access.azp !== clientId || access.sub !== id.sub || access.sid !== id.sid) throw new SignInError('expired', 'token_mismatch');
    // A fresh sign-in was asked for. The address could have been changed by hand on the way, so only the signed time counts.
    if (flow.freshFrom !== undefined && !(Number.isSafeInteger(id.auth_time) && id.auth_time >= flow.freshFrom - 5)) throw new SignInError('not_fresh', 'sign_in_not_fresh');
    return { flow, id, access, accessToken: tokens.access_token };
  }

  async function finish(request) {
    const { flow, id, access, accessToken } = await exchange(request);
    // Entry first: someone who may not enter must leave no account behind here.
    const authorization = `Bearer ${accessToken}`, entry = await ask('/v1/application-entry', { headers: { authorization } });
    if (entry.contract !== 'accesslobby.app-entry.v0.1' || entry.clientId !== clientId || entry.admitted !== true) throw new SignInError('unavailable', 'entry_malformed');
    const askedAt = now(), me = await ask('/v1/me', { headers: { authorization, 'x-accesslobby-session-receipt': '1' } }), peer = me.peerSession;
    if (me.contract !== 'accesslobby.identity.v0.1' || me.person?.status !== 'active' || !uuid.test(me.person.id ?? '') || !record(peer) ||
        peer.contract !== 'accesslobby.peer-session.v0.1' || !/^[A-Za-z0-9_-]{43}$/.test(peer.receipt ?? '') || !Number.isSafeInteger(peer.expiresAt) ||
        peer.expiresAt * 1000 <= now() || peer.expiresAt > access.exp || !(peer.checkAfterSeconds > 0) || !(peer.offlineGraceSeconds > 0)) throw new SignInError('unavailable', 'identity_malformed');
    const person = { id: me.person.id.toLowerCase(), issuer, subject: id.sub, email: typeof id.email === 'string' ? id.email : null, emailVerified: id.email_verified === true,
      name: typeof id.name === 'string' ? id.name : null };
    const organization = website ? await sharedOrganization(authorization, me.person.id) : undefined;
    const signedInAt = Number.isSafeInteger(id.auth_time) && id.auth_time > 0 ? id.auth_time : null;
    const held = { person, ...(signedInAt ? { signedInAt } : {}), ...(organization ? { organization } : {}), receipt: peer.receipt, checkedAt: askedAt, check: Math.min(peer.checkAfterSeconds, maximumCheckSeconds),
      grace: Math.min(peer.offlineGraceSeconds, maximumGraceSeconds) }, ended = cookie(flowCookie, '', 0);
    if (flow.account !== undefined) {
      // Two accounts are to be connected. Nothing is saved, and nobody is signed in, until the person has seen both and said yes.
      const until = Math.min(peer.expiresAt, Math.floor(now() / 1000) + connectSeconds);
      return redirect(new URL(localPath(flow.returnTo), origin).href, [cookie(connectCookie, await sealed('connect', { ...held, account: flow.account, sessionUntil: peer.expiresAt }, until), connectSeconds), ended]);
    }
    // Whatever the app returns here comes back with every session: its own user ID, for example.
    const data = onSignIn ? await onSignIn(person, organization, { signedInAt: signedInAt && new Date(signedInAt * 1000), fresh: flow.freshFrom !== undefined }) ?? null : null;
    return redirect(new URL(localPath(flow.returnTo), origin).href, [await started({ ...held, data }, peer.expiresAt), ended]);
  }

  // ---- Is the session still good? One check per receipt at a time, remembered in this process only. ----
  const checks = new Map();
  const remember = (id, state) => {
    checks.delete(id);
    if (checks.size >= 10_000) checks.delete(checks.keys().next().value);
    checks.set(id, state); return state;
  };

  const sessionFrom = async value => sessionOf(await open('session', value));
  async function sessionOf(claims) {
    if (!claims || !record(claims.person)) return { state: 'signed-out' };
    const id = await digest(claims.receipt), known = checks.get(id) ?? remember(id, { checkedAt: claims.checkedAt, triedAt: -Infinity, ended: false, running: null });
    const active = () => {
      if (known.ended || now() >= claims.exp * 1000) return { state: 'signed-out' };
      const age = now() - known.checkedAt;
      return age >= 0 && age < claims.grace * 1000 ? { state: 'active', person: claims.person, data: claims.data, signedInAt: claims.signedInAt ? new Date(claims.signedInAt * 1000) : null, ...(website ? { organization: claims.organization ?? { state: 'unavailable' } } : {}), expiresAt: new Date(claims.exp * 1000) } : { state: 'unavailable' };
    };
    const started = now();
    if (known.ended || (started - known.checkedAt >= 0 && started - known.checkedAt < claims.check * 1000)) return active();
    if (!known.running && started - known.triedAt >= Math.min(retryMs, claims.check * 1000)) {
      known.triedAt = started;
      known.running = (async () => {
        try {
          const reply = await ask('/v1/peer-sessions/status', { method: 'POST', headers: { authorization: `PeerSession ${claims.receipt}`, 'x-accesslobby-client-id': clientId } });
          if (reply.contract !== 'accesslobby.peer-session.v0.1' || typeof reply.active !== 'boolean') return;
          // The time spent waiting for the answer counts against the session, never for it.
          if (reply.active) known.checkedAt = started; else known.ended = true;
        } catch (error) { if (error.code === 'invalid_peer_session') known.ended = true; /* Otherwise an outage: only the remaining grace applies. */ }
      })().finally(() => { known.running = null; });
    }
    await known.running;
    return active();
  }

  // ---- Connecting an account this app already has ----
  const accountMark = async account => {
    // Without it, one person could finish what another one started in the same browser.
    if (typeof account !== 'string' || !account || account.length > 1000) throw new TypeError('AccessLobby: account must name the current sign-in in your app, for example its session ID and user ID');
    return digest(`${clientId}:${account}`);
  };
  const waiting = async (request, account) => {
    const mark = await accountMark(account), claims = await open('connect', readCookie(request.headers.get('cookie'), connectCookie));
    return claims && record(claims.person) && claims.account === mark ? claims : null;
  };

  const page = error => new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${error.title}</title>
<style>:root{color-scheme:light dark}body{font:1rem/1.6 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.25rem}a{display:inline-block;padding:.6rem 0}</style>
<main><h1>${error.title}</h1><p>${error.detail}</p>${error.requestId ? `<p>Request ID: <code>${error.requestId}</code></p>` : ''}<p><a href="/">Go to the start page</a></p></main></html>`,
  { status: error.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  const failed = async (error, request) => {
    const known = error instanceof SignInError ? error : new SignInError('setup', 'app_error');
    // Never the error text itself: it could hold an address with a one-time code.
    options.onError?.({ kind: known.kind, code: known.code, requestId: known.requestId, cause: error instanceof SignInError ? undefined : error });
    return options.errorPage ? options.errorPage(known, request) : page(known);
  };

  return {
    sessionCookie, origin,

    /** Send the person to AccessLobby. `?returnTo=/path` brings them back there; `?create=1` opens "Create account".
     * `?fresh=1` asks for the password or passkey again, also from somebody who is signed in, and `callback` refuses anything older.
     * `email` fills in the address, for a shopper who already typed it. It proves nothing. Take it from your server, never from the page's address. */
    async signIn(request, { email } = {}) {
      try {
        const query = new URL(request.url).searchParams, create = query.get('create') === '1', fresh = query.get('fresh') === '1';
        return await begin({ returnTo: localPath(query.get('returnTo') ?? '/') }, fresh, { ...(create ? { prompt: 'create' } : {}),
          ...(typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? { login_hint: email } : {}) });
      } catch (error) { return failed(error, request); }
    },

    /** Start connecting the account somebody already has in this app. Call it only for a person who is signed in the old way.
     * `account` names that sign-in, for example its session ID and user ID together. It must be the same at every step.
     * AccessLobby asks for the password or passkey again. The person then comes back to `confirmPath`, your page that shows both accounts. */
    async connect(request, { account, confirmPath }) {
      const mark = await accountMark(account);
      if (localPath(confirmPath) !== confirmPath) throw new TypeError('AccessLobby: confirmPath must be a path');
      if (cookiePath !== '/' && !confirmPath.startsWith(`${cookiePath}/`)) throw new TypeError('AccessLobby: confirmPath must be inside cookiePath');
      try { return await begin({ returnTo: confirmPath, account: mark }, true); } catch (error) { return failed(error, request); }
    },

    /** For your page at `confirmPath`: the AccessLobby person who waits to be connected, or null. Nothing is saved yet. */
    async pendingConnection(request, { account }) {
      const claims = await waiting(request, account);
      return claims && { person: claims.person, expiresAt: new Date(claims.exp * 1000) };
    },

    /** POST only, from your own page: the person said yes. `save(person)` stores the link; it must refuse a second link by throwing
     * `new SignInError('already_connected', 'your_reason')`. What it returns comes back as `session.data`. The person is then signed in with AccessLobby. */
    async finishConnection(request, { account, save, returnTo = '/' }) {
      if (typeof save !== 'function') throw new TypeError('AccessLobby: save must be a function');
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
      if (request.headers.get('origin') !== origin) return new Response('Origin rejected', { status: 403 });
      const claims = await waiting(request, account);
      try {
        if (!claims) throw new SignInError('expired', 'connection_not_waiting');
        const { state } = await sessionOf(claims);
        if (state !== 'active') throw state === 'unavailable' ? new SignInError('unavailable', 'api_unavailable') : new SignInError('ended', 'session_ended');
        const { person, signedInAt, organization, receipt, checkedAt, check, grace, sessionUntil } = claims;
        const data = await save(person) ?? null;
        return redirect(new URL(localPath(returnTo), origin).href, [await started({ person, data, ...(signedInAt ? { signedInAt } : {}), ...(organization ? { organization } : {}),
          receipt, checkedAt, check, grace }, sessionUntil), cookie(connectCookie, '', 0)]);
      } catch (error) { return failed(error, request); }
    },

    /** The registered callback address. Checks everything, then starts the session. */
    async callback(request) {
      try { return await finish(request); } catch (error) { return failed(error, request); }
    },

    /** `active` (with person and data), `signed-out`, or `unavailable`: ask to try again, never say "no access". */
    session(request) { return sessionFrom(readCookie(request.headers.get('cookie'), sessionCookie)); },
    sessionFrom,

    /** POST only. Ends the session in this app; with the form field `everywhere=1`, the AccessLobby sign-in in this browser too. */
    async signOut(request) {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
      if (request.headers.get('origin') !== origin) return new Response('Origin rejected', { status: 403 });
      const clear = [cookie(sessionCookie, '', 0)], claims = await open('session', readCookie(request.headers.get('cookie'), sessionCookie));
      const form = new URLSearchParams((await request.text()).slice(0, 1024)), everywhere = form.get('everywhere') === '1';
      if (claims) { const id = await digest(claims.receipt); remember(id, { ...checks.get(id), checkedAt: claims.checkedAt, ended: true, running: null }); }
      if (!everywhere) return redirect(new URL(signedOutPath, origin).href, clear);
      try {
        const { end_session_endpoint: endpoint } = await discover();
        if (claims) {
          try { await ask('/v1/peer-sessions/end', { method: 'POST', headers: { authorization: `PeerSession ${claims.receipt}`, 'x-accesslobby-client-id': clientId } }); }
          catch (error) { if (error.code !== 'invalid_peer_session') throw error; /* Already ended. */ }
        }
        const target = new URL(endpoint);
        target.searchParams.set('client_id', clientId); target.searchParams.set('post_logout_redirect_uri', options.logoutUri ?? `${origin}/`);
        return redirect(target.href, clear);
      } catch (error) {
        const response = await failed(new SignInError('signed_in_elsewhere', 'shared_sign_out_unavailable'), request), headers = new Headers(response.headers);
        headers.append('set-cookie', clear[0]);
        return new Response(response.body, { status: response.status, headers });
      }
    },
  };
}
