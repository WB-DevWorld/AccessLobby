import { randomBytes } from 'node:crypto';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import Provider, { errors, interactionPolicy, type AdapterFactory, type ClientMetadata, type Configuration, type JWKS, type KoaContextWithOIDC } from 'oidc-provider';
import { ExternalAdmission } from './external-admission.js';
import { ExternalIdentityStore } from './external-identities.js';
import { pageHeaders, signedOutPage, signOutPage, unavailablePage, unfinishedPage } from './external-pages.js';
import { ExternalSessionEndings } from './external-session-endings.js';
import { ExternalSignInState, stateHash } from './external-sign-in-state.js';
import { AccessLobbySignIn, type UpstreamFlow, type UpstreamOptions } from './external-upstream.js';
import { PostgresIdentityStore } from './identity.js';
import { lockRequestAuthentication, RequestAuthenticationError } from './request-authentication.js';

/**
 * EXT-001. "Sign in with AccessLobby" for outside companies' apps: its own
 * OpenID Connect issuer, separate from the one AccessLobby's own apps use.
 *
 * An app learns a private ID for its company, a session number made for that
 * app alone, and a name or email address only when the person allowed it. The
 * access token is random text with nothing inside; it works only at /me here.
 *
 * Nothing starts this service: its entry point (EXT-002) is switched off, and
 * its container (EXT-003) is a separate file that no environment installs.
 */
export const signInPurpose = 'sign_in';
/** What the person currently allows. Anything but `allowed` releases nothing. */
export type Release = (personId: string, applicationId: string) => Promise<{ state: string; name: boolean; email: boolean;
  /** One organization that approved this app and that the person chose (CNS-004). */
  work?: { organization: string; role: string; workspace: string } | null }>;
export interface ExternalSignInOptions {
  issuer: string;
  /** Private signing keys. Never shared with AccessLobby's own issuer. */
  jwks: JWKS;
  cookieKeys: string[];
  upstream: Omit<UpstreamOptions, 'redirectUri'>;
  release: Release;
  /** AccessLobby's permission page. It returns to `returnTo` with the interaction number. */
  permissionUrl: (applicationId: string, interaction: string) => string;
  /** Used to tell apps that a sign-in ended. */
  fetcher?: typeof fetch;
  /** Behind a TLS proxy that sets X-Forwarded-* itself. */
  trustProxy?: boolean;
}
export const previousSubjectClaim = 'accesslobby_previous_sub', workClaim = 'accesslobby_work';
const accessTokenSeconds = 300;
const interactionSeconds = 900;
const uidPattern = /^[A-Za-z0-9_-]{10,64}$/;

interface Profile { name?: string; email?: string }
interface LoginResult { accountId: string; ts: number; accesslobbySession?: string }

export function externalSignIn(pool: Pool, options: ExternalSignInOptions): { provider: Provider; handler: RequestListener; endings: ExternalSessionEndings } {
  const issuer = new URL(options.issuer);
  if ((issuer.protocol !== 'https:' && issuer.hostname !== '127.0.0.1') || issuer.pathname !== '/' || options.issuer.endsWith('/')) throw new Error('invalid_external_issuer');
  if (options.issuer === new URL(options.upstream.issuer).origin) throw new Error('external_issuer_must_be_separate');
  if (!options.cookieKeys.length || options.cookieKeys.some(key => key.length < 32)) throw new Error('invalid_cookie_keys');
  const upstream = new AccessLobbySignIn({ ...options.upstream, redirectUri: `${options.issuer}/signed-in` });
  const admission = new ExternalAdmission(pool), identities = new ExternalIdentityStore(pool), people = new PostgresIdentityStore(pool);
  const flows = new ExternalSignInState(pool, 'UpstreamFlow');
  // Name and email address live here only for the minutes between permission and use.
  const pendingProfiles = new ExternalSignInState(pool, 'PendingProfile'), releasedProfiles = new ExternalSignInState(pool, 'ReleasedProfile');

  const clientStore = {
    async find(clientId: string): Promise<ClientMetadata | undefined> {
      const app = /^[a-z0-9_-]{1,80}$/.test(clientId) ? await admission.client(clientId) : undefined;
      return app && { client_id: app.clientId, accesslobby_application_id: app.applicationId, redirect_uris: [app.redirectUri],
        post_logout_redirect_uris: [app.logoutUri], response_types: ['code'], grant_types: ['authorization_code'],
        token_endpoint_auth_method: 'none', subject_type: 'pairwise', id_token_signed_response_alg: 'RS256',
        ...(app.backchannelLogoutUri ? { backchannel_logout_uri: app.backchannelLogoutUri, backchannel_logout_session_required: true } : {}) };
    },
    async upsert() { throw new Error('external_clients_are_read_only'); }, async destroy() {}, async consume() {},
    async findByUid() { return undefined; }, async findByUserCode() { return undefined; }, async revokeByGrantId() {},
  };
  const adapter: AdapterFactory = model => model === 'Client' ? clientStore : new ExternalSignInState(pool, model);
  const applicationOf = (client: { [key: string]: unknown } | undefined) => String(client?.accesslobby_application_id ?? '');

  // Every request goes through AccessLobby's own sign-in, which usually passes
  // straight through. So an ended AccessLobby session is never outlived here.
  const policy = interactionPolicy.base();
  policy.remove('login');
  policy.add(new interactionPolicy.Prompt({ name: 'login', requestable: true },
    new interactionPolicy.Check('accesslobby_sign_in', 'sign-in is required', 'login_required',
      ctx => ctx.oidc.result?.login ? interactionPolicy.Check.NO_NEED_TO_PROMPT : interactionPolicy.Check.REQUEST_PROMPT)), 0);

  const subject = async (personId: string, applicationId: string) => (await identities.subjectFor(personId, applicationId)).subject;

  const configuration: Configuration = {
    adapter, jwks: options.jwks, cookies: { keys: options.cookieKeys, long: { signed: true, sameSite: 'lax' }, short: { signed: true, sameSite: 'lax' } },
    subjectTypes: ['pairwise'], responseTypes: ['code'], scopes: ['openid', 'profile', 'email', 'work'],
    claims: { openid: ['sub', previousSubjectClaim], profile: ['name'], email: ['email', 'email_verified'], work: [workClaim] },
    clientAuthMethods: ['none'], pkce: { required: () => true }, extraClientMetadata: { properties: ['accesslobby_application_id'] },
    clientBasedCORS: () => false,
    ...(options.fetcher ? { fetch: options.fetcher } : {}),
    features: {
      devInteractions: { enabled: false }, resourceIndicators: { enabled: false }, dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false }, revocation: { enabled: true }, backchannelLogout: { enabled: true },
      rpInitiatedLogout: { enabled: true, logoutSource: (ctx, form) => page(ctx, signOutPage(form, !!ctx.oidc.client)),
        postLogoutSuccessSource: ctx => page(ctx, signedOutPage(!!ctx.oidc.client)) },
    },
    ttl: { AccessToken: accessTokenSeconds, AuthorizationCode: 60, IdToken: 300, Interaction: interactionSeconds,
      Session: 12 * 60 * 60, Grant: accessTokenSeconds + 60 },
    async pairwiseIdentifier(ctx, personId, client) {
      // Without a request this is a sign-out message, which may only repeat an ID the app holds.
      if (ctx) return subject(personId, applicationOf(client));
      const known = await identities.existingSubject(personId, applicationOf(client));
      if (!known) throw new Error('external_subject_unknown');
      return known;
    },
    interactions: { policy, url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    renderError(ctx, out) {
      // The app's developer sees the code; the person sees what to do.
      page(ctx, ctx.status >= 500 ? unavailablePage : unfinishedPage(out.error));
    },
    async loadExistingGrant(ctx) {
      const login = ctx.oidc.result?.login as LoginResult | undefined, client = ctx.oidc.client, session = ctx.oidc.session;
      if (!login || !client || session?.accountId !== login.accountId) return undefined;
      const applicationId = applicationOf(client), allowed = await release(login.accountId, applicationId);
      if (!allowed || !await admission.admit(login.accountId, applicationId, true)) return undefined;
      const asked = [...ctx.oidc.requestParamOIDCScopes];
      const grant = new ctx.oidc.provider.Grant({ accountId: login.accountId, clientId: client.clientId });
      const granted = asked.filter(scope => scope === 'openid' || (scope === 'profile' && allowed.name) || (scope === 'email' && allowed.email) || (scope === 'work' && !!allowed.work));
      const refused = asked.filter(scope => !granted.includes(scope));
      grant.addOIDCScope(granted.join(' '));
      if (refused.length) grant.rejectOIDCScope(refused.join(' '));
      const grantId = await grant.save();
      await endings.signedInAgain(login.accountId, applicationId);
      if (login.accesslobbySession && session.uid) await endings.link(login.accesslobbySession, session.uid);
      const pending = ctx.oidc.entities.Interaction?.cid ? await pendingProfiles.take(ctx.oidc.entities.Interaction.cid) as Profile | undefined : undefined;
      const profile: Profile = { ...(allowed.name && pending?.name ? { name: pending.name } : {}), ...(allowed.email && pending?.email ? { email: pending.email } : {}) };
      if (Object.keys(profile).length) await releasedProfiles.upsert(grantId, { ...profile }, accessTokenSeconds + 60);
      return grant;
    },
    async findAccount(ctx, personId, token) {
      const signedInAt = token ? (token as { iat?: number }).iat : ctx.oidc.session?.loginTs;
      if (!await admission.personCurrent(personId, signedInAt)) return undefined;
      const applicationId = applicationOf(ctx.oidc.client);
      // Asked again whenever data is about to leave, so stopping works at once.
      const allowed = token ? await release(personId, applicationId) : undefined;
      if (token && (!allowed || !await admission.admit(personId, applicationId, false))) return undefined;
      return {
        accountId: personId,
        async claims() {
          if (!allowed) return { sub: personId };
          const grantId = (token as { grantId?: string }).grantId;
          const profile = grantId ? await releasedProfiles.find(grantId) as Profile | undefined : undefined;
          const { previousSubject } = await identities.subjectFor(personId, applicationId);
          return { sub: personId, ...(previousSubject ? { [previousSubjectClaim]: previousSubject } : {}),
            ...(allowed.name && profile?.name ? { name: profile.name } : {}),
            ...(allowed.email && profile?.email ? { email: profile.email, email_verified: true } : {}),
            ...(allowed.work ? { [workClaim]: { organization: allowed.work.organization, role: allowed.work.role, workspace: allowed.work.workspace } } : {}) };
        },
      };
    },
  };
  const provider = new Provider(options.issuer, configuration);
  const endings = new ExternalSessionEndings(pool, provider);
  provider.proxy = options.trustProxy === true;

  async function release(personId: string, applicationId: string) {
    const answer = await options.release(personId, applicationId);
    return answer.state === 'allowed' ? answer : undefined;
  }

  const fail = (request: IncomingMessage, response: ServerResponse, description: string) =>
    provider.interactionFinished(request, response, { error: 'access_denied', error_description: description }, { mergeWithLastSubmission: false });

  async function begin(request: IncomingMessage, response: ServerResponse, uid: string) {
    const details = await provider.interactionDetails(request, response);
    if (details.uid !== uid) throw new errors.SessionNotFound('interaction mismatch');
    const params = details.params as { client_id: string; prompt?: string; max_age?: number };
    if (details.prompt.name === 'login') {
      const state = `${uid}.${randomBytes(32).toString('base64url')}`;
      const { url, flow } = await upstream.start(state, { again: (params.prompt ?? '').split(' ').includes('login'),
        ...(params.max_age === undefined ? {} : { maxAge: Number(params.max_age) }) });
      await flows.upsert(state, { ...flow }, interactionSeconds);
      return redirect(response, url);
    }
    const app = await admission.client(params.client_id);
    if (!app) return fail(request, response, 'application_unavailable');
    return redirect(response, options.permissionUrl(app.applicationId, uid));
  }

  async function signedIn(request: IncomingMessage, response: ServerResponse, uid: string, query: URLSearchParams) {
    const details = await provider.interactionDetails(request, response);
    const state = query.get('state') ?? '', code = query.get('code');
    // Used once, and only in the browser and for the request that started it.
    const flow = details.uid === uid && details.prompt.name === 'login' && state.startsWith(`${uid}.`) ? await flows.take(state) as UpstreamFlow | undefined : undefined;
    if (!flow) throw new errors.SessionNotFound('sign-in expired');
    if (!code) return fail(request, response, 'sign_in_cancelled');
    const params = details.params as { client_id: string; max_age?: number };
    const result = await upstream.finish(code, flow, params.max_age === undefined ? undefined : Number(params.max_age));
    const person = await people.resolve(result.actor);
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await lockRequestAuthentication(db, person.id, result.actor);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      if (!(error instanceof RequestAuthenticationError)) throw error;
      return fail(request, response, 'account_unavailable');
    } finally { db.release(); }
    const app = await admission.client(params.client_id);
    if (!app || !await admission.admit(person.id, app.applicationId, false)) return fail(request, response, 'application_entry_denied');
    if (details.cid && (result.name || result.email)) {
      await pendingProfiles.upsert(details.cid, { ...(result.name ? { name: result.name } : {}), ...(result.email ? { email: result.email } : {}) }, interactionSeconds);
    }
    return provider.interactionFinished(request, response, { login: { accountId: person.id, ts: result.signedInAt,
      ...(result.actor.sid ? { accesslobbySession: stateHash(result.actor.sid) } : {}) } });
  }

  async function permission(request: IncomingMessage, response: ServerResponse, uid: string) {
    const details = await provider.interactionDetails(request, response);
    const person = details.session?.accountId, app = await admission.client((details.params as { client_id: string }).client_id);
    if (details.uid !== uid || details.prompt.name !== 'consent' || !person || !app) throw new errors.SessionNotFound('permission request expired');
    // The page's own answer is never trusted: the recorded decision is read.
    if (!await release(person, app.applicationId)) return fail(request, response, 'permission_not_given');
    return provider.interactionFinished(request, response, { consent: {} });
  }

  const inner = provider.callback();
  const handler: RequestListener = (request, response) => {
    // The library builds the addresses it publishes from the request. They are
    // this service's own, whatever name or header a request carries.
    request.headers.host = issuer.host;
    delete request.headers['x-forwarded-host'];
    delete request.headers[':authority'];
    if (options.trustProxy) request.headers['x-forwarded-proto'] = issuer.protocol.slice(0, -1);
    void (async () => {
      const url = new URL(request.url ?? '/', options.issuer);
      if (url.pathname === '/signed-in' && request.method === 'GET') {
        const uid = (url.searchParams.get('state') ?? '').split('.')[0]!;
        if (!uidPattern.test(uid)) return plain(response, 400);
        // The browser's proof of this sign-in is a cookie for that path only.
        return redirect(response, `/interaction/${uid}/signed-in${url.search}`);
      }
      if (url.pathname === '/accesslobby-signed-out' && request.method === 'POST') {
        let ended: string;
        try { ended = await upstream.endedSession(new URLSearchParams(await body(request)).get('logout_token') ?? ''); }
        catch { return plain(response, 400); }
        await endings.accessLobbySignedOut(stateHash(ended));
        response.writeHead(200, headers).end();
        return;
      }
      const match = /^\/interaction\/([A-Za-z0-9_-]{10,64})(\/signed-in|\/permission)?$/.exec(url.pathname);
      if (!match) return inner(request, response);
      if (request.method !== 'GET') return plain(response, 405);
      if (match[2] === '/signed-in') return signedIn(request, response, match[1]!, url.searchParams);
      if (match[2] === '/permission') return permission(request, response, match[1]!);
      return begin(request, response, match[1]!);
    })().catch(error => {
      const refused = error instanceof errors.OIDCProviderError;
      if (!refused) console.error(JSON.stringify({ event: 'external.sign_in_failed', category: (error as Error)?.name }));
      if (!response.headersSent) plain(response, refused ? 400 : 503);
      else response.end();
    });
  };
  return { provider, handler, endings };
}

const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' };
async function body(request: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > 16384) throw new Error('body_too_large');
  }
  return text;
}
function redirect(response: ServerResponse, location: string) { response.writeHead(303, { ...headers, location }).end(); }
function plain(response: ServerResponse, status: number) {
  response.writeHead(status, pageHeaders).end(status >= 500 ? unavailablePage : unfinishedPage());
}
function page(ctx: KoaContextWithOIDC, html: string) {
  ctx.set(pageHeaders);
  ctx.body = html;
}
