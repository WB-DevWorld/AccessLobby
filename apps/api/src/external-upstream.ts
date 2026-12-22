import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AuthenticatedSubject } from './auth.js';

/** A completed AccessLobby sign-in, seen by the outside sign-in service. */
export interface UpstreamSignIn {
  actor: AuthenticatedSubject;
  signedInAt: number;
  name?: string;
  /** Only an address the person has confirmed. */
  email?: string;
}
export interface UpstreamFlow { nonce: string; verifier: string }
export interface UpstreamOptions { issuer: string; clientId: string; redirectUri: string; fetcher?: typeof fetch }
interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
const secret = () => randomBytes(32).toString('base64url');

const logoutEvent = 'http://schemas.openid.net/event/backchannel-logout';

/** People always sign in at AccessLobby's own sign-in pages (EXT-001). The
 * outside service is one client of it and never sees a password. */
export class AccessLobbySignIn {
  private document?: Promise<Discovery>;
  private keys?: ReturnType<typeof createRemoteJWKSet>;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: UpstreamOptions) { this.fetcher = options.fetcher ?? fetch; }

  private discover(): Promise<Discovery> {
    this.document ??= (async () => {
      const response = await this.fetcher(`${this.options.issuer}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      const document = response.ok ? await response.json() as Discovery : undefined;
      if (document?.issuer !== this.options.issuer) throw new Error('sign_in_service_unavailable');
      return document;
    })().catch(error => { this.document = undefined; throw error; });
    return this.document;
  }

  async start(state: string, options: { again: boolean; maxAge?: number }): Promise<{ url: string; flow: UpstreamFlow }> {
    const flow = { nonce: secret(), verifier: secret() };
    const url = new URL((await this.discover()).authorization_endpoint);
    url.search = new URLSearchParams({ client_id: this.options.clientId, redirect_uri: this.options.redirectUri, response_type: 'code',
      scope: 'openid profile email', state, nonce: flow.nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      ...(options.again ? { prompt: 'login' } : {}), ...(options.maxAge === undefined ? {} : { max_age: String(options.maxAge) }) }).toString();
    return { url: url.href, flow };
  }

  async finish(code: string, flow: UpstreamFlow, maxAge?: number): Promise<UpstreamSignIn> {
    const document = await this.discover();
    const response = await this.fetcher(document.token_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: this.options.clientId, redirect_uri: this.options.redirectUri,
        code, code_verifier: flow.verifier }) });
    if (!response.ok) throw new Error('sign_in_exchange_failed');
    const { id_token: idToken } = await response.json() as { id_token?: string };
    if (!idToken) throw new Error('sign_in_exchange_failed');
    this.keys ??= createRemoteJWKSet(new URL(document.jwks_uri));
    const { payload } = await jwtVerify(idToken, this.keys, { issuer: this.options.issuer, audience: this.options.clientId, algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'iat', 'auth_time'] });
    const signedInAt = payload.auth_time;
    if (payload.nonce !== flow.nonce || !payload.sub || !Number.isSafeInteger(signedInAt) ||
        (Array.isArray(payload.aud) && payload.aud.length !== 1)) throw new Error('sign_in_invalid');
    if (maxAge !== undefined && Math.floor(Date.now() / 1000) - (signedInAt as number) > maxAge + 5) throw new Error('sign_in_too_old');
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim().slice(0, 200) : undefined;
    const email = payload.email_verified === true && typeof payload.email === 'string' ? payload.email : undefined;
    return { signedInAt: signedInAt as number, ...(name ? { name } : {}), ...(email ? { email } : {}),
      actor: { issuer: this.options.issuer, subject: payload.sub, client: this.options.clientId, expiresAt: payload.exp!, issuedAt: payload.iat!,
        authTime: signedInAt as number, ...(typeof payload.sid === 'string' && payload.sid ? { sid: payload.sid } : {}) } };
  }

  /** The session number in AccessLobby's own signed sign-out message. */
  async endedSession(token: string): Promise<string> {
    this.keys ??= createRemoteJWKSet(new URL((await this.discover()).jwks_uri));
    const { payload } = await jwtVerify(token, this.keys, { issuer: this.options.issuer, audience: this.options.clientId, algorithms: ['RS256'],
      clockTolerance: 5, maxTokenAge: '5 minutes' });
    const event = (payload.events as Record<string, unknown> | undefined)?.[logoutEvent];
    if (!event || typeof event !== 'object' || typeof payload.sid !== 'string' || !payload.sid || 'nonce' in payload) throw new Error('invalid_sign_out');
    return payload.sid;
  }
}
