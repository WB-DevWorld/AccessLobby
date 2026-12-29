import { companySlug } from './company-sign-in';
import { errors, createRemoteJWKSet, jwtVerify, EncryptJWT, jwtDecrypt } from 'jose';
import { randomBytes, createHash } from 'node:crypto';

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const required = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing ${key}`);
  return value;
};
export const origin = () => {
  const url = new URL(required('WEB_BASE_URL'));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('WEB_BASE_URL requires HTTPS outside localhost');
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('WEB_BASE_URL must be a plain origin');
  }
  return url.origin;
};
export const issuer = () => required('OIDC_ISSUER');
export const clientId = () => required('OIDC_CLIENT_ID');
export const callbackUrl = () => `${origin()}/auth/callback`;
export const secureCookie = () => origin().startsWith('https://');
export const flowCookie = () => secureCookie() ? '__Host-al-flow' : 'al-flow';
/** Present: do not look for an existing sign-in by ourselves. Set after one try, and by signing out here (SES-009). */
export const askedCookie = () => secureCookie() ? '__Host-al-asked' : 'al-asked';
export const askedSeconds = 10 * 60;
export const sessionCookie = () => secureCookie() ? '__Host-al-session' : 'al-session';
/** The browser keeps the sealed session this long, past the token's own expiry
 * (sealUntil), so an expired envelope can start a silent renewal. An expired
 * envelope grants nothing: unseal refuses it and every reader treats it as
 * signed out. Equal to the longest sign-in, the opt-in 30 days (SES-004). */
export const sessionCookieSeconds = 30 * 24 * 60 * 60;
export function clearCookie(response: { cookies: { set: (name: string, value: string, options: Record<string, unknown>) => void } }, name: string) {
  response.cookies.set(name, '', { httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: 0 });
}

export const sessionSecret = () => key();
function key() {
  const bytes = Buffer.from(required('SESSION_SECRET'), 'base64url');
  if (bytes.length !== 32) throw new Error('SESSION_SECRET must encode 32 random bytes');
  return bytes;
}
export async function seal(value: Record<string, unknown>, seconds: number) {
  return new EncryptJWT(value).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt().setExpirationTime(`${seconds}s`).encrypt(key());
}
/** Absolute cutoff for sessions: callback work must not extend token/receipt life. */
export async function sealUntil(value: Record<string, unknown>, expiresAt: number) {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) throw new Error('Invalid session expiry');
  return new EncryptJWT(value).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt().setExpirationTime(expiresAt).encrypt(key());
}
export async function unseal(value: string) {
  const { payload } = await jwtDecrypt(value, key(), { clockTolerance: 5 });
  return payload;
}

/** JRN-001: unseal forgives five seconds, but the API refuses the token inside from its own end on. A page
 * opened in those seconds has to renew too, so this counts from one second before the end, without a margin. */
export async function sessionOver(value: string): Promise<boolean> {
  try {
    const { exp } = await unseal(value);
    return typeof exp === 'number' && exp <= Math.floor(Date.now() / 1000) + 1;
  } catch (error) { return error instanceof errors.JWTExpired; }
}

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint: string }
export async function discover(): Promise<Discovery> {
  const configured = issuer();
  const url = new URL(configured);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error('OIDC issuer requires HTTPS');
  }
  const response = await fetch(`${configured}/.well-known/openid-configuration`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Issuer unavailable');
  const doc = await response.json() as Discovery;
  if (doc.issuer !== configured) throw new Error('Issuer mismatch');
  for (const endpoint of [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri, doc.end_session_endpoint]) {
    if (new URL(endpoint).origin !== url.origin) throw new Error('OIDC endpoint origin mismatch');
  }
  return doc;
}
/** Registration and email verification wait for a person to open an email, so
 * their pending flow lives as long as the engine's 30-minute login timeout and
 * the 30-minute verification link set by reconcile-realm.sh. A company's own
 * sign-in may ask for its own second step, so it gets the same time. */
export function flowSeconds(intent: string | null): number {
  return intent === 'register' || intent === 'verify-email' || intent === 'company' ? 1800 : 300;
}
export function challenge() {
  const state = base64url(randomBytes(32));
  const nonce = base64url(randomBytes(32));
  const verifier = base64url(randomBytes(32));
  const codeChallenge = base64url(createHash('sha256').update(verifier).digest());
  return { state, nonce, verifier, codeChallenge };
}
/** Request assurance from the issuer; this URL never establishes authority.
 * kcAction comes only from parseSignInAction's finite list (sign-in-actions.ts). */
export function authorizationUrl(doc: Pick<Discovery, 'authorization_endpoint'>,
  flow: { state: string; nonce: string; codeChallenge: string }, intent: 'register' | 'switch' | 'operator' | 'verify-email' | 'two-step' | 'renew' | 'company' | 'confirm' | null, kcAction?: string, company?: string, loginHint?: string) {
  const url = new URL(doc.authorization_endpoint);
  for (const [name, value] of Object.entries({ client_id: clientId(), redirect_uri: callbackUrl(), response_type: 'code',
    scope: 'openid profile email', state: flow.state, nonce: flow.nonce, code_challenge: flow.codeChallenge, code_challenge_method: 'S256' })) {
    url.searchParams.set(name, value);
  }
  if (intent === 'register') url.searchParams.set('prompt', 'create');
  if (intent === 'switch') url.searchParams.set('prompt', 'login');
  // Fills in the address of the account the person chose. It proves nothing about who signs in.
  if (loginHint !== undefined) url.searchParams.set('login_hint', loginHint);
  // OWN-003 `confirm` is the same for a person who is no operator: the engine asks for the second step, or helps to set one up.
  if (intent === 'operator' || intent === 'confirm') url.searchParams.set('acr_values', '2');
  // Renewal never shows a page: the issuer answers at once with a code or an error.
  if (intent === 'renew') url.searchParams.set('prompt', 'none');
  // Application-initiated action: the engine sends the email and proves the mailbox.
  if (intent === 'verify-email') url.searchParams.set('kc_action', 'VERIFY_EMAIL');
  // Application-initiated action: the engine sets up the authenticator app on its own pages.
  if (intent === 'two-step') url.searchParams.set('kc_action', 'CONFIGURE_TOTP');
  // SSO-001: a hint, never a permission. Without that company the engine shows its ordinary page.
  if ((intent === 'company') !== (company !== undefined)) throw new Error('A company sign-in names one company');
  if (company !== undefined) {
    if (!companySlug(company)) throw new Error('Invalid company');
    url.searchParams.set('kc_idp_hint', `company-${company}`);
  }
  if (kcAction !== undefined) {
    if (intent !== null || !/^[A-Za-z_-]{1,40}(?::[0-9a-f-]{36})?$/.test(kcAction)) throw new Error('Invalid application-initiated action');
    url.searchParams.set('kc_action', kcAction);
  }
  return url;
}
export async function exchange(code: string, verifier: string, nonce: string) {
  const doc = await discover();
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId(), code,
    code_verifier: verifier, redirect_uri: callbackUrl() });
  // Endpoint-origin validation must also hold for the actual code/verifier POST.
  // Fetch otherwise follows 307/308 responses and forwards that body elsewhere.
  const response = await fetch(doc.token_endpoint, { method: 'POST', body, redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Code exchange failed');
  const receivedAt = Math.floor(Date.now() / 1000);
  const tokens = await response.json() as { access_token: string; id_token: string; expires_in: number };
  if (typeof tokens.access_token !== 'string' || !tokens.access_token || typeof tokens.id_token !== 'string' || !tokens.id_token ||
      !Number.isSafeInteger(tokens.expires_in) || tokens.expires_in <= 0) throw new Error('Invalid token response');
  const keys = createRemoteJWKSet(new URL(doc.jwks_uri));
  const client = clientId();
  const { payload: identity } = await jwtVerify(tokens.id_token, keys, {
    issuer: doc.issuer, audience: client, algorithms: ['RS256'], clockTolerance: 5,
    requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
  });
  // No other ID-token audiences are configured as trusted for this relying party.
  const audiences = Array.isArray(identity.aud) ? identity.aud : [identity.aud];
  if (!audiences.every(audience => audience === client) ||
      (identity.azp !== undefined && identity.azp !== client) ||
      typeof identity.sub !== 'string' || !identity.sub ||
      !Number.isSafeInteger(identity.exp) || identity.exp! <= 0 ||
      !Number.isSafeInteger(identity.iat) || identity.iat! < 0 ||
      identity.iat! > Math.floor(Date.now() / 1000) + 5 || identity.nonce !== nonce) {
    throw new Error('ID token claims rejected');
  }
  const { payload: access } = await jwtVerify(tokens.access_token, keys, {
    issuer: doc.issuer, audience: 'accesslobby-api', algorithms: ['RS256'], clockTolerance: 5,
    requiredClaims: ['sub', 'exp', 'azp'],
  });
  if (access.azp !== client || access.sub !== identity.sub ||
      !Number.isSafeInteger(access.exp) || access.exp! <= 0 ||
      (access.iat !== undefined && (!Number.isSafeInteger(access.iat) || access.iat < 0 ||
        access.iat > Math.floor(Date.now() / 1000) + 5)) ||
      ((identity.sid !== undefined || access.sid !== undefined) &&
        (typeof identity.sid !== 'string' || !identity.sid || access.sid !== identity.sid))) {
    throw new Error('Access token binding rejected');
  }
  // Preserve the verified bearer/response cutoffs across later JWKS and account
  // awaits. ID-token verification remains separate from API bearer lifetime.
  return { ...tokens, subject: identity.sub, givenName: typeof identity.given_name === 'string' ? identity.given_name : null,
    profile: { name: identity.name, email: identity.email, preferred_username: identity.preferred_username } as Record<string, unknown>, expires_at: Math.min(receivedAt + Math.min(tokens.expires_in, 3600), access.exp!) };
}
