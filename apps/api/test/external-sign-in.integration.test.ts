import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createRemoteJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { ApplicationStore } from '../src/applications.js';
import { ExternalIdentityStore } from '../src/external-identities.js';
import { auditExternalPrivacy, type ExternalExposure } from '../src/external-privacy.js';
import { externalSignIn } from '../src/external-sign-in.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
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
interface Human { subject: string; sid: string; authTime: number; name: string; email: string; verified: boolean }
async function accessLobby(current: { human: Human | null; seen: URLSearchParams[] }) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'up', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { nonce: string; challenge: string; human: Human }>();
  return listen(origin => async (request, response) => {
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
}

type Permission = { state: string; name: boolean; email: boolean };
async function fixture(run: (f: Awaited<ReturnType<typeof build>>) => Promise<void>) {
  const f = await build();
  try { await run(f); } finally { f.stop(); await f.db.close(); }
}
async function build() {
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
  const upstream = await accessLobby(lobby);
  const ended = new Map<string, string>();
  const permissions = new Map<string, Permission>();
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...await exportJWK(privateKey), kid: 'outside-1', alg: 'RS256', use: 'sig' };
  const service = await listen(origin => externalSignIn(db.pool, { issuer: origin, jwks: { keys: [jwk as never] }, cookieKeys: [randomBytes(32).toString('hex')],
    upstream: { issuer: `${upstream.origin}/realms/test`, clientId: 'accesslobby-external' },
    release: async (_person, id) => permissions.get(id) ?? { state: 'not_asked', name: false, email: false },
    fetcher: async (target, init) => {
      ended.set(new URL(String(target)).hostname.split('.')[0]!, new URLSearchParams(String(init?.body)).get('logout_token')!);
      return new Response(null, { status: 200 });
    },
    permissionUrl: (id, uid) => `https://web.example.test/apps/sharing/${id}/sign_in?continue=${uid}` }).handler);
  const keys = createRemoteJWKSet(new URL(`${service.origin}/jwks`));

  /** One browser: a cookie jar that honours paths, and never leaves the two local servers. */
  const browser = () => {
    const jar: { name: string; value: string; path: string }[] = [];
    const get = async (target: string, form?: URLSearchParams): Promise<{ status: number; location: string | null; text: string }> => {
      const url = new URL(target);
      const cookie = jar.filter(c => url.origin === service.origin && url.pathname.startsWith(c.path)).map(c => `${c.name}=${c.value}`).join('; ');
      const response = await fetch(url, { redirect: 'manual', headers: { cookie }, ...(form ? { method: 'POST', body: form } : {}) });
      if (url.origin === service.origin) for (const line of response.headers.getSetCookie()) {
        const [pair, ...attributes] = line.split(/;\s*/), split = pair!.indexOf('='), name = pair!.slice(0, split), value = pair!.slice(split + 1);
        const path = attributes.find(a => a.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
        const at = jar.findIndex(c => c.name === name && c.path === path);
        if (at >= 0) jar.splice(at, 1);
        if (value) jar.push({ name, value, path });
      }
      const location = response.headers.get('location');
      return { status: response.status, location: location && new URL(location, url).href, text: await response.text() };
    };
    /** Follows redirects until the app, the permission page or an answer without a redirect. */
    const follow = async (target: string, form?: URLSearchParams) => {
      for (let step = 0; step < 12; step++) {
        const answer = await get(target, form);
        form = undefined;
        if (!answer.location) return { ...answer, url: target };
        if (![service.origin, upstream.origin].includes(new URL(answer.location).origin)) return { ...answer, url: answer.location };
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
  return { db, owner, ended, keys, organizations, identities, app, ama, lobby, permissions, allow, browser, exchange, userinfo, complete, service, upstream,
    stop: () => { for (const { server } of [service, upstream]) { server.closeAllConnections(); server.close(); } } };
}

test('two companies cannot match a person, and one company’s apps share only the private ID (EXT-001)', live, () => fixture(async f => {
  const [seller, clinic] = [(await f.organizations.create(f.owner, 'Seller')).id, (await f.organizations.create(f.owner, 'Clinic')).id];
  await f.identities.confirmCompany(seller, 'Seller Ltd', 'review-1');
  const apps = [await f.app(seller), await f.app(seller), await f.app(clinic)];
  for (const app of apps) f.allow(app.id);
  const browser = f.browser(), exposures: ExternalExposure[] = [], tokens: string[] = [];
  for (const [index, app] of apps.entries()) {
    const signedIn = await browser.signIn(app);
    const seen = await f.complete(app, signedIn);
    tokens.push(seen.accessToken);
    // What reaches the app through the address bar carries only its own code.
    assert.deepEqual([...signedIn.query.keys()].sort(), ['code', 'iss', 'state']);
    exposures.push({ clientId: app.clientId, subject: seen.idToken.sub as string, ...(index < 2 ? { companyGroup: 'seller' } : {}),
      idToken: seen.idToken, accessToken: null, userInfo: seen.userInfo });
  }
  assert.equal(new Set(exposures.map(e => e.idToken.sid)).size, 3);
  assert(exposures.every(e => typeof e.idToken.sid === 'string' && e.idToken.sid));
  const person = (await f.db.pool.query<{ person_id: string }>('SELECT person_id FROM iam_subject_links WHERE subject=$1', [f.ama.subject])).rows[0]!.person_id;
  const audit = auditExternalPrivacy(exposures, [person, f.ama.subject, f.ama.sid, f.ama.name, f.ama.email, seller, clinic]);
  assert.deepEqual(audit.findings, []);
  assert.equal(audit.passed, true);
  // The stored state holds no usable code, token or browser session.
  const stored = JSON.stringify((await f.db.pool.query('SELECT * FROM external_sign_in_state')).rows);
  for (const token of tokens) assert(!stored.includes(token));
  // The same browser coming back keeps its session number inside one app.
  const again = await f.complete(apps[0]!, await browser.signIn(apps[0]!));
  assert.equal(again.idToken.sid, exposures[0]!.idToken.sid);
  assert.equal(again.idToken.sub, exposures[0]!.subject);
}));

test('nothing is released before the person allows it, and stopping works at once', live, () => fixture(async f => {
  const app = await f.app((await f.organizations.create(f.owner, 'Seller')).id), browser = f.browser();
  const asked = await browser.signIn(app, { scope: 'openid profile email' });
  assert.equal(asked.landed.origin + asked.landed.pathname, `https://web.example.test/apps/sharing/${app.id}/sign_in`);
  const back = `${f.service.origin}/interaction/${asked.query.get('continue')}/permission`;
  // Someone else's browser cannot finish it.
  assert.equal((await f.browser().get(back)).status, 400);
  // Coming back without a recorded permission ends the request.
  assert.equal(new URL((await browser.follow(back)).url).searchParams.get('error'), 'access_denied');
  assert.equal((await f.db.pool.query('SELECT 1 FROM external_subjects')).rowCount, 0);

  const second = await browser.signIn(app, { scope: 'openid profile email' });
  f.allow(app.id, false, true);
  const landed = new URL((await browser.follow(`${f.service.origin}/interaction/${second.query.get('continue')}/permission`)).url);
  const seen = await f.complete(app, { query: landed.searchParams, verifier: second.verifier });
  assert.deepEqual(Object.keys(seen.userInfo).sort(), ['email', 'email_verified', 'sub']);
  assert.equal(seen.userInfo.email, f.ama.email);
  assert(!('email' in seen.idToken) && !('name' in seen.idToken));

  const third = await browser.signIn(app);
  f.permissions.set(app.id, { state: 'withdrawn', name: false, email: false });
  assert.equal((await f.userinfo(seen.accessToken)).status, 401);
  assert.equal((await f.exchange(app, third.query.get('code')!, third.verifier)).status, 400);
}));

test('an unconfirmed email address is never shared', live, () => fixture(async f => {
  const app = await f.app((await f.organizations.create(f.owner, 'Seller')).id);
  f.ama.verified = false;
  f.allow(app.id, true, true);
  const seen = await f.complete(app, await f.browser().signIn(app, { scope: 'openid profile email' }));
  assert.deepEqual(Object.keys(seen.userInfo).sort(), ['name', 'sub']);
}));

test('codes work once, only for their app and with their proof', live, () => fixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const [app, other] = [await f.app(company), await f.app(company)], browser = f.browser();
  f.allow(app.id); f.allow(other.id);
  const first = await browser.signIn(app), code = first.query.get('code')!;
  assert.equal((await f.exchange(other, code, first.verifier)).status, 400);
  assert.equal((await f.exchange(app, code, randomBytes(32).toString('base64url'))).status, 400);
  const second = await browser.signIn(app);
  const both = await Promise.all([1, 2].map(() => f.exchange(app, second.query.get('code')!, second.verifier)));
  assert.equal(both.filter(response => response.status === 200).length, 1);
  // Without a proof challenge the request never starts.
  const plain = new URL(browser.start(app).url);
  plain.searchParams.delete('code_challenge'); plain.searchParams.delete('code_challenge_method');
  assert.equal(new URL((await browser.follow(plain.href)).url).searchParams.get('error'), 'invalid_request');
  assert.equal((await browser.get(browser.start({ ...app, callback: 'https://evil.example.test/callback' }).url)).status, 400);
}));

test('AccessLobby is always asked, so an ended, suspended or different account is never reused', live, () => fixture(async f => {
  const app = await f.app((await f.organizations.create(f.owner, 'Seller')).id), browser = f.browser();
  f.allow(app.id);
  const first = await f.complete(app, await browser.signIn(app));
  assert.equal(f.lobby.seen.length, 1);
  await browser.signIn(app, { prompt: 'login', max_age: '600' });
  assert.equal(f.lobby.seen.at(-1)!.get('prompt'), 'login');
  assert.equal(f.lobby.seen.at(-1)!.get('max_age'), '600');
  assert.equal((await browser.signIn(app, { prompt: 'none' })).query.get('error'), 'login_required');
  // AccessLobby's session ended: this service must not sign the person in by itself.
  f.lobby.human = null;
  assert.equal((await browser.signIn(app)).query.get('error'), 'access_denied');

  f.lobby.human = f.ama;
  const pending = await browser.signIn(app);
  await f.db.pool.query("UPDATE persons SET status='suspended' WHERE id=(SELECT person_id FROM iam_subject_links WHERE subject=$1)", [f.ama.subject]);
  assert.equal((await f.exchange(app, pending.query.get('code')!, pending.verifier)).status, 400);
  assert.equal((await f.userinfo(first.accessToken)).status, 401);
  assert.equal((await browser.signIn(app)).query.get('error'), 'access_denied');
}));

test('a different person in the same browser never gets the first person’s identity or session number', live, () => fixture(async f => {
  const app = await f.app((await f.organizations.create(f.owner, 'Seller')).id), browser = f.browser();
  f.allow(app.id);
  const first = await f.complete(app, await browser.signIn(app));
  f.lobby.human = { ...f.ama, subject: `kc-${randomUUID()}`, sid: `shared-${randomUUID()}`, email: 'kofi@example.test' };
  // The browser first ends the earlier person's sign-in, with a page that submits itself.
  const { verifier, url } = browser.start(app), answer = await browser.follow(url);
  const xsrf = /name="xsrf" value="([^"]+)"/.exec(answer.text)![1]!;
  const landed = await browser.follow(`${f.service.origin}/session/end/confirm`, new URLSearchParams({ xsrf, logout: 'yes' }));
  const second = await f.complete(app, { query: new URL(landed.url).searchParams, verifier });
  assert.notEqual(second.idToken.sub, first.idToken.sub);
  assert.notEqual(second.idToken.sid, first.idToken.sid);
  // The app was told that the first person's sign-in ended.
  const { payload } = await jwtVerify(f.ended.get(app.clientId)!, f.keys, { audience: app.clientId });
  assert.equal(payload.sid, first.idToken.sid);
  assert.equal(payload.sub, first.idToken.sub);
}));

test('signing out tells each app about its own session only, and an app without that address gets no session number', live, () => fixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const apps = [await f.app(company), await f.app(company)], quiet = await f.app(company, 'authenticated_open', false), browser = f.browser();
  const seen = [];
  for (const app of apps) { f.allow(app.id); seen.push(await f.complete(app, await browser.signIn(app))); }
  f.allow(quiet.id);
  assert(!('sid' in (await f.complete(quiet, await browser.signIn(quiet))).idToken));
  const page = await browser.get(`${f.service.origin}/session/end`);
  const xsrf = /name="xsrf" value="([^"]+)"/.exec(page.text)![1]!;
  await browser.follow(`${f.service.origin}/session/end/confirm`, new URLSearchParams({ xsrf, logout: 'yes' }));
  for (const [index, app] of apps.entries()) {
    const { payload } = await jwtVerify(f.ended.get(app.clientId)!, f.keys, { audience: app.clientId });
    assert.equal(payload.sid, seen[index]!.idToken.sid);
    assert.equal(payload.sub, seen[index]!.idToken.sub);
    assert.equal((await f.userinfo(seen[index]!.accessToken)).status, 401);
  }
}));

test('entry rules still apply, and a closed or first-party app is not a client here', live, () => fixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const invited = await f.app(company, 'grant_required'), browser = f.browser();
  f.allow(invited.id);
  assert.equal((await browser.signIn(invited)).query.get('error_description'), 'application_entry_denied');
  const person = (await f.db.pool.query<{ person_id: string }>('SELECT person_id FROM iam_subject_links WHERE subject=$1', [f.ama.subject])).rows[0]!.person_id;
  await f.db.pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)", [invited.id, person, f.owner]);
  const signedIn = await browser.signIn(invited);
  assert(signedIn.query.get('code'));
  for (const change of ["trust_class='first_party'", "trust_class='external',status='requested'", "trust_class='external',status='suspended'"]) {
    await f.db.pool.query(`UPDATE applications SET ${change} WHERE id=$1`, [invited.id]);
    const refused = await browser.follow(browser.start(invited).url);
    assert.equal(refused.status, 400);
    assert.match(refused.text, /invalid_client/);
  }
  assert.equal((await f.exchange(invited, signedIn.query.get('code')!, signedIn.verifier)).status, 401);
}));
