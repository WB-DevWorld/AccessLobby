import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { ApplicationStore } from '../src/applications.js';
import { ExternalIdentityStore } from '../src/external-identities.js';
import { externalSignIn } from '../src/external-sign-in.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

async function listen(make: (origin: string) => RequestListener | Promise<RequestListener>): Promise<{ origin: string; server: Server }> {
  let handler: RequestListener = (_request, response) => { response.writeHead(503).end(); };
  const server = createServer((request, response) => handler(request, response));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  handler = await make(origin);
  return { origin, server };
}

/** A stand-in for AccessLobby's own sign-in service, with one shared session per person. */
export interface Human { subject: string; sid: string; authTime: number; name: string; email: string; verified: boolean }
async function accessLobby(current: { human: Human | null; seen: URLSearchParams[] }) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'up', alg: 'RS256', use: 'sig' };
  const signedOutMessage = (origin: string, sid: string, claims: Record<string, unknown> = {}) => new SignJWT({ sid, jti: randomUUID(),
    events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'up' })
    .setIssuer(`${origin}/realms/test`).setAudience('accesslobby-external').setIssuedAt().setExpirationTime('2m').sign(privateKey);
  const codes = new Map<string, { nonce: string; challenge: string; human: Human }>();
  const running = await listen(origin => async (request, response) => {
    const issuer = `${origin}/realms/test`, url = new URL(request.url!, origin);
    const json = (value: unknown, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
    if (url.pathname.endsWith('/openid-configuration')) return json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/certs` });
    if (url.pathname.endsWith('/certs')) return json({ keys: [jwk] });
    if (url.pathname.endsWith('/auth')) {
      current.seen.push(url.searchParams);
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.searchParams.set('state', url.searchParams.get('state')!);
      if (current.human) {
        const code = randomUUID();
        codes.set(code, { nonce: url.searchParams.get('nonce')!, challenge: url.searchParams.get('code_challenge')!, human: current.human });
        back.searchParams.set('code', code);
      } else back.searchParams.set('error', 'access_denied');
      return response.writeHead(302, { location: back.href }).end();
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body), entry = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    if (!entry || challengeOf(form.get('code_verifier') ?? '') !== entry.challenge) return json({ error: 'invalid_grant' }, 400);
    const { human } = entry;
    json({ id_token: await new SignJWT({ nonce: entry.nonce, sid: human.sid, auth_time: human.authTime, name: human.name, email: human.email, email_verified: human.verified })
      .setProtectedHeader({ alg: 'RS256', kid: 'up' }).setIssuer(issuer).setAudience('accesslobby-external').setSubject(human.subject)
      .setIssuedAt().setExpirationTime('5m').sign(privateKey) });
  });
  return { ...running, signedOutMessage: (sid: string, claims?: Record<string, unknown>) => signedOutMessage(running.origin, sid, claims) };
}

type Permission = { state: string; name: boolean; email: boolean };
/** Signs a person in on a real sign-in page: given the page, returns the form's address and fields. */
export type SignInPage = (html: string) => { action: string; form: URLSearchParams };
/** `real` runs the same journeys against a real Keycloak realm instead of the stand-in. */
export async function externalFixture(run: (f: Awaited<ReturnType<typeof build>>) => Promise<void>, real?: { issuer: string; page: SignInPage }) {
  const f = await build(real);
  try { await run(f); } finally { f.stop(); await f.db.close(); }
}
async function build(real?: { issuer: string; page: SignInPage }) {
  const db = await openIsolatedDatabase();
  const owner = randomUUID();
  await db.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [owner]);
  // The real database refuses an active outside app. Only this disposable copy lifts that, to test what would run.
  const gate = (await db.pool.query<{ conname: string }>(`SELECT conname FROM pg_constraint WHERE conrelid='applications'::regclass
    AND contype='c' AND pg_get_constraintdef(oid) LIKE '%first_party%' AND pg_get_constraintdef(oid) LIKE '%activated_at%'`)).rows;
  assert.equal(gate.length, 1);
  await db.pool.query(`ALTER TABLE applications DROP CONSTRAINT ${gate[0]!.conname}`);
  const organizations = new OrganizationStore(db.pool), apps = new ApplicationStore(db.pool, []), identities = new ExternalIdentityStore(db.pool);
  const app = async (organizationId: string, admission = 'authenticated_open', signOutAddress = true) => {
    const clientId = `outside-${randomUUID().slice(0, 8)}`, callback = `https://${clientId}.example.test/callback`;
    const { id } = await apps.request(owner, { clientId, name: clientId, redirectUri: callback, logoutUri: `https://${clientId}.example.test/`,
      ...(signOutAddress ? { backchannelLogoutUri: `https://${clientId}.example.test/ended` } : {}),
      visibility: 'hidden', admission, organizationId });
    await db.pool.query("UPDATE applications SET trust_class='external',status='active',activated_at=now(),origin_verified_at=now() WHERE id=$1", [id]);
    await identities.register(id);
    return { id, clientId, callback };
  };
  const ama: Human = { subject: `kc-${randomUUID()}`, sid: `shared-${randomUUID()}`, authTime: now(), name: 'Ama Example', email: 'ama@example.test', verified: true };
  const lobby = { human: ama as Human | null, seen: [] as URLSearchParams[] };
  const standIn = real ? undefined : await accessLobby(lobby);
  const upstreamIssuer = real?.issuer ?? `${standIn!.origin}/realms/test`, upstreamOrigin = new URL(upstreamIssuer).origin;
  let prompts = 0;
  const ended = new Map<string, string>();
  const permissions = new Map<string, Permission>();
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...await exportJWK(privateKey), kid: 'outside-1', alg: 'RS256', use: 'sig' };
  let endings!: ReturnType<typeof externalSignIn>['endings'];
  const down = new Set<string>();
  const service = await listen(origin => { const made = externalSignIn(db.pool, { issuer: origin, jwks: { keys: [jwk as never] }, cookieKeys: [randomBytes(32).toString('hex')],
    upstream: { issuer: upstreamIssuer, clientId: 'accesslobby-external' },
    release: async (_person, id) => permissions.get(id) ?? { state: 'not_asked', name: false, email: false },
    fetcher: async (target, init) => {
      const name = new URL(String(target)).hostname.split('.')[0]!;
      if (down.has(name)) return new Response(null, { status: 503 });
      ended.set(name, new URLSearchParams(String(init?.body)).get('logout_token')!);
      return new Response(null, { status: 200 });
    },
    permissionUrl: (id, uid) => `https://web.example.test/apps/sharing/${id}/sign_in?continue=${uid}` }); endings = made.endings; return made.handler; });
  const keys = createRemoteJWKSet(new URL(`${service.origin}/jwks`));

  /** One browser: a cookie jar that honours paths, and never leaves the two local servers. */
  const browser = () => {
    const jar: { origin: string; name: string; value: string; path: string }[] = [];
    const get = async (target: string, form?: URLSearchParams): Promise<{ status: number; location: string | null; text: string }> => {
      const url = new URL(target);
      const cookie = jar.filter(c => c.origin === url.origin && url.pathname.startsWith(c.path)).map(c => `${c.name}=${c.value}`).join('; ');
      const response = await fetch(url, { redirect: 'manual', headers: { cookie }, ...(form ? { method: 'POST', body: form } : {}) });
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...attributes] = line.split(/;\s*/), split = pair!.indexOf('='), name = pair!.slice(0, split), value = pair!.slice(split + 1);
        const path = attributes.find(a => a.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
        const at = jar.findIndex(c => c.origin === url.origin && c.name === name && c.path === path);
        if (at >= 0) jar.splice(at, 1);
        if (value) jar.push({ origin: url.origin, name, value, path });
      }
      const location = response.headers.get('location');
      return { status: response.status, location: location && new URL(location, url).href, text: await response.text() };
    };
    /** Follows redirects until the app, the permission page or an answer without a redirect. */
    const follow = async (target: string, form?: URLSearchParams) => {
      for (let step = 0; step < 12; step++) {
        const answer = await get(target, form);
        form = undefined;
        if (!answer.location && real && new URL(target).origin === upstreamOrigin) {
          prompts++;
          ({ action: target, form } = real.page(answer.text));
          continue;
        }
        if (!answer.location) return { ...answer, url: target };
        if (![service.origin, upstreamOrigin].includes(new URL(answer.location).origin)) return { ...answer, url: answer.location };
        target = answer.location;
      }
      throw new Error('redirect_loop');
    };
    const start = (client: { clientId: string; callback: string }, extra: Record<string, string> = {}) => {
      const verifier = randomBytes(32).toString('base64url');
      const url = `${service.origin}/auth?${new URLSearchParams({ client_id: client.clientId, redirect_uri: client.callback, response_type: 'code', scope: 'openid',
        state: 'app-state', nonce: 'app-nonce', code_challenge_method: 'S256', code_challenge: challengeOf(verifier), ...extra })}`;
      return { verifier, url };
    };
    const signIn = async (client: { clientId: string; callback: string }, extra: Record<string, string> = {}) => {
      const { verifier, url } = start(client, extra), landed = new URL((await follow(url)).url);
      return { verifier, landed, query: landed.searchParams };
    };
    return { get, follow, start, signIn };
  };
  const exchange = (client: { clientId: string; callback: string }, code: string, verifier: string) => fetch(`${service.origin}/token`, { method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.clientId, redirect_uri: client.callback, code, code_verifier: verifier }) });
  const userinfo = (token: string) => fetch(`${service.origin}/me`, { headers: { authorization: `Bearer ${token}` } });
  const complete = async (client: { clientId: string; callback: string }, signedIn: { query: URLSearchParams; verifier: string }) => {
    assert.equal(signedIn.query.get('state'), 'app-state');
    const response = await exchange(client, signedIn.query.get('code')!, signedIn.verifier);
    assert.equal(response.status, 200);
    const tokens = await response.json() as { id_token: string; access_token: string; refresh_token?: string };
    const { payload } = await jwtVerify(tokens.id_token, keys, { issuer: service.origin, audience: client.clientId });
    assert.equal(payload.nonce, 'app-nonce');
    assert.equal(tokens.refresh_token, undefined);
    assert(!tokens.access_token.includes('.'));
    const info = await userinfo(tokens.access_token);
    assert.equal(info.status, 200);
    return { idToken: payload as Record<string, unknown>, accessToken: tokens.access_token, userInfo: await info.json() as Record<string, unknown> };
  };
  const allow = (id: string, name = false, email = false) => permissions.set(id, { state: 'allowed', name, email });
  return { db, owner, ended, down, endings, keys, signedOutMessage: standIn?.signedOutMessage, organizations, identities, app, ama, lobby, permissions, allow, browser, exchange, userinfo, complete, service, prompts: () => prompts,
    stop: () => { for (const running of [service, standIn]) { running?.server.closeAllConnections(); running?.server.close(); } } };
}

