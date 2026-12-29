import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { SignJWT, exportJWK, jwtVerify } from 'jose';
import { SignInError, createAccessLobby, localPath } from '../index.mjs';

const issuer = 'https://id.test/realms/one', api = 'https://api.test', origin = 'https://app.test', clientId = 'example';
const signing = generateKeyPairSync('rsa', { modulusLength: 2048 }), appKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwks = { keys: [{ ...await exportJWK(signing.publicKey), kid: 'k', alg: 'RS256', use: 'sig' }] };
const personId = randomUUID();
let clock, world;

/** A small issuer and API. `world` changes what they answer. */
const service = async (input, init = {}) => {
  const url = new URL(input), at = Math.floor(clock / 1000), refuse = (status, error) => Response.json({ error, requestId: 'req-1' }, { status });
  world.calls.push(url.pathname);
  if (world.down?.includes(url.pathname)) throw new TypeError('fetch failed');
  if (url.pathname.endsWith('openid-configuration')) return Response.json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/certs`, end_session_endpoint: `${issuer}/logout`, ...world.discovery });
  if (url.pathname.endsWith('/certs')) return Response.json(jwks);
  if (url.pathname.endsWith('/token')) {
    world.tokenRequest = init.body;
    const sign = claims => new SignJWT({ sub: 'subject', sid: 'sid-1', azp: clientId, iss: issuer, iat: at, exp: at + 900, ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).sign(signing.privateKey);
    return Response.json({ id_token: await sign({ aud: clientId, nonce: world.nonce, email: 'a@b.test', email_verified: true, ...world.id }), access_token: await sign({ aud: ['accesslobby-api'], ...world.access }) });
  }
  if (url.pathname === '/v1/application-entry') return world.entry ? refuse(...world.entry) : Response.json({ contract: 'accesslobby.app-entry.v0.1', clientId, admitted: true, applicationId: randomUUID() });
  if (url.pathname === '/v1/me') return Response.json({ contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' },
    peerSession: { contract: 'accesslobby.peer-session.v0.1', receipt: 'r'.repeat(43), expiresAt: at + 900, checkAfterSeconds: 30, offlineGraceSeconds: 90 }, ...world.me });
  if (url.pathname === '/v1/my-organizations') {
    assert.equal(init.headers['x-accesslobby-memberships-contract'], 'accesslobby.memberships.v0.3');
    return world.organizationRefusal ? refuse(...world.organizationRefusal) : Response.json({ contract: 'accesslobby.memberships.v0.3', person: { id: personId },
      choice: { state: world.organizations?.length ? 'chosen' : 'not_chosen', path: `/apps/connected/${clientId}/organization` }, organizations: world.organizations ?? [], ...world.sharing });
  }
  if (url.pathname === '/v1/peer-sessions/status') return world.status ? refuse(...world.status) : Response.json({ contract: 'accesslobby.peer-session.v0.1', active: world.active, expiresAt: at + 900, checkAfterSeconds: 30 });
  if (url.pathname === '/v1/peer-sessions/end') return Response.json({ ended: true });
  throw new Error(`Unexpected ${url}`);
};
const kit = (options = {}) => createAccessLobby({ issuer, api, origin, clientId, cookieSecret: 's'.repeat(32), fetch: service, now: () => clock, onError: error => world.errors.push(error.code), ...options });
const cookieOf = (response, name) => response.headers.getSetCookie().map(item => item.split(';')[0]).find(item => item.startsWith(name)) ?? '';
const request = (path, cookie = '', init = {}) => new Request(origin + path, { ...init, headers: { cookie, ...init.headers } });
const start = async (app, path = '/auth/sign-in?returnTo=/reports?x=1') => {
  const response = await app.signIn(request(path)), query = new URL(response.headers.get('location')).searchParams;
  world.nonce = query.get('nonce');
  return { query, cookie: cookieOf(response, '__Host-al-flow'), headers: response.headers };
};
const signIn = async app => {
  const { query, cookie } = await start(app);
  return app.callback(request(`/auth/callback?code=c&state=${query.get('state')}`, cookie));
};
const session = (app, response) => app.session(request('/', cookieOf(response, '__Host-al-session')));

beforeEach(() => { clock = Date.now(); world = { calls: [], errors: [], active: true }; });

test('sign-in uses PKCE, state and nonce, and comes back to the page the person wanted', async () => {
  const app = kit({ onSignIn: person => ({ user: `local-${person.subject}` }) }), { query, headers } = await start(app);
  assert.deepEqual([query.get('code_challenge_method'), query.get('redirect_uri'), query.get('scope')], ['S256', `${origin}/auth/callback`, 'openid profile email']);
  assert.match(headers.getSetCookie()[0], /^__Host-al-flow=.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1800; Secure$/);
  const response = await signIn(app);
  assert.equal(response.headers.get('location'), `${origin}/reports?x=1`);
  const current = await session(app, response);
  assert.deepEqual([current.state, current.person.id, current.person.emailVerified, current.data], ['active', personId, true, { user: 'local-subject' }]);
  const cookie = cookieOf(response, '__Host-al-session');
  assert(!cookie.includes('r'.repeat(43)) && !Buffer.from(cookie, 'base64url').includes('r'.repeat(43)), 'the receipt is encrypted');
  assert(world.calls.indexOf('/v1/application-entry') < world.calls.indexOf('/v1/me'), 'entry is asked first');
});

test('a person who may not enter gets no session and no local account', async () => {
  let created = 0;
  for (const [entry, kind, status] of [[[403, 'application_entry_denied'], 'do not have access', 403], [[403, 'application_signup_closed'], 'not taking new members', 403],
    [[403, 'identity_suspended'], 'suspended', 403], [[401, 'session_ended'], 'sign-in ended', 401], [[503, 'identity_unavailable'], 'not available', 503], [[429, 'request_budget_exceeded'], 'Too many', 429]]) {
    world.entry = entry;
    const response = await signIn(kit({ onSignIn: () => { created++; } }));
    assert.equal(response.status, status);
    assert.match(await response.text(), new RegExp(kind));
    assert.equal(cookieOf(response, '__Host-al-session'), '');
  }
  assert.equal(created, 0);
});

test('a changed state, nonce, audience, client, subject or issuer is refused', async () => {
  const app = kit(), { cookie } = await start(app);
  assert.equal((await app.callback(request('/auth/callback?code=c&state=other', cookie))).status, 400);
  assert.equal((await app.callback(request('/auth/callback?code=c&state=x'))).status, 400);
  for (const change of [{ id: { nonce: 'other' } }, { id: { azp: 'other' } }, { access: { azp: 'other' } }, { access: { sub: 'other' } },
    { access: { sid: 'other' } }, { id: { exp: 1 } }, { id: { iss: 'https://other.test' } }]) {
    world = { calls: [], errors: [], active: true, ...change };
    assert.equal((await signIn(app)).status, 400, JSON.stringify(change));
    assert(!world.calls.includes('/v1/me'));
  }
  for (const change of [{ id: { aud: 'other' } }, { access: { aud: 'other' } }]) {
    world = { calls: [], errors: [], active: true, ...change };
    assert.deepEqual([(await signIn(app)).status, world.errors], [500, ['token_aud_invalid']], 'a setup mistake is not called a slow sign-in');
  }
  world = { calls: [], errors: [], discovery: { issuer: 'https://other.test' } };
  assert.equal((await kit().signIn(request('/auth/sign-in'))).status, 500);
});

test('a cookie from another app, another secret or the sign-in step is not a session', async () => {
  const app = kit(), response = await signIn(app), value = cookieOf(response, '__Host-al-session').split('=')[1], { cookie } = await start(app);
  for (const other of [kit({ cookieSecret: 'z'.repeat(32) }), kit({ clientId: 'other' })]) assert.equal((await other.sessionFrom(value)).state, 'signed-out');
  assert.equal((await app.sessionFrom(cookie.split('=')[1])).state, 'signed-out');
  assert.equal((await app.sessionFrom(`${value}x`)).state, 'signed-out');
});

test('the session is checked every 30 seconds, once, and ends when AccessLobby says so', async () => {
  const app = kit(), response = await signIn(app), checks = () => world.calls.filter(path => path.endsWith('/status')).length;
  clock += 29_000; await session(app, response); assert.equal(checks(), 0);
  clock += 2_000;
  const many = await Promise.all(Array.from({ length: 5 }, () => session(app, response)));
  assert.deepEqual([checks(), many.every(item => item.state === 'active')], [1, true]);
  clock += 31_000; world.active = false;
  assert.equal((await session(app, response)).state, 'signed-out');
  world.active = true; clock += 31_000;
  assert.equal((await session(app, response)).state, 'signed-out', 'an ended session does not return');
  const second = await signIn(kit()); clock += 901_000;
  assert.equal((await session(kit(), second)).state, 'signed-out', 'and never outlives the receipt');
});

test('an outage keeps a checked session for under 90 seconds, then says unavailable, then recovers', async () => {
  const app = kit(), response = await signIn(app);
  world.down = ['/v1/peer-sessions/status'];
  clock += 40_000; assert.equal((await session(app, response)).state, 'active');
  clock += 50_000; assert.equal((await session(app, response)).state, 'unavailable');
  assert.equal((await session(kit(), response)).state, 'unavailable', 'a new process has the same limit');
  world.down = []; clock += 16_000; assert.equal((await session(app, response)).state, 'active');
  world.status = [401, 'invalid_peer_session']; clock += 31_000; assert.equal((await session(app, response)).state, 'signed-out');
});

test('signing out needs a form on this app, and ends this app or the shared sign-in', async () => {
  const app = kit(), response = await signIn(app), cookie = cookieOf(response, '__Host-al-session');
  const post = (body, from = origin) => app.signOut(request('/auth/sign-out', cookie, { method: 'POST', body, headers: { origin: from } }));
  assert.equal((await app.signOut(request('/auth/sign-out', cookie))).status, 405);
  assert.equal((await post('', 'https://evil.test')).status, 403);
  assert.equal((await session(app, response)).state, 'active');
  const here = await post('');
  assert.deepEqual([here.headers.get('location'), world.calls.includes('/v1/peer-sessions/end')], [`${origin}/`, false]);
  assert.equal((await session(app, response)).state, 'signed-out', 'a copied cookie no longer works here');
  const all = new URL((await post('everywhere=1')).headers.get('location'));
  assert.deepEqual([all.pathname.endsWith('/logout'), all.searchParams.get('client_id'), world.calls.includes('/v1/peer-sessions/end')], [true, clientId, true]);
  world.down = ['/v1/peer-sessions/end'];
  const partial = await post('everywhere=1');
  assert.deepEqual([partial.status, /signed out of this app only/.test(await partial.text()), /Max-Age=0/.test(partial.headers.getSetCookie()[0])], [503, true, true]);
});

test('with the organization option, the app sees only the organization the person chose', async () => {
  const website = 'https://accesslobby.test', chooseUrl = `${website}/apps/connected/${clientId}/organization`, given = [];
  const app = kit({ organization: true, website, onSignIn: (_, organization) => { given.push(organization.state); } });
  const shared = async () => (await session(app, await signIn(app))).organization;
  assert.deepEqual(await shared(), { state: 'not_chosen', chooseUrl });
  const row = { id: randomUUID(), name: 'Ama’s Shop', role: 'owner', organizationStatus: 'active', organizationType: 'business', typeStatus: 'self_described', businessCategory: null };
  world.organizations = [row];
  assert.deepEqual(await shared(), { state: 'chosen', chooseUrl, id: row.id, name: row.name, role: 'owner', status: 'active', type: 'business', typeStatus: 'self_described' });
  world.organizations = []; world.sharing = { choice: { state: 'none', path: `/apps/connected/${clientId}/organization` } };
  assert.deepEqual(await shared(), { state: 'none', chooseUrl });
  assert.deepEqual(given, ['not_chosen', 'chosen', 'none']);
});

test('an organization outage does not stop sign-in, and a wrong reply is refused', async () => {
  const app = kit({ organization: true, website: 'https://accesslobby.test' }), path = `/apps/connected/${clientId}/organization`;
  const row = { id: randomUUID(), name: 'Ama’s Shop', role: 'owner', organizationStatus: 'active', organizationType: null, typeStatus: 'self_described' };
  for (const refusal of [[503, 'identity_unavailable'], [429, 'request_budget_exceeded']]) {
    world.organizationRefusal = refusal;
    const current = await session(app, await signIn(app));
    assert.deepEqual([current.state, current.organization], ['active', { state: 'unavailable' }]);
  }
  world.organizationRefusal = [403, 'identity_suspended']; assert.equal((await signIn(app)).status, 403);
  world.organizationRefusal = undefined;
  for (const [organizations, sharing] of [[[row, { ...row, id: randomUUID() }], {}], [[row], { choice: { state: 'none', path } }], [[row], { person: { id: randomUUID() } }],
    [[row], { contract: 'accesslobby.memberships.v0.1' }], [[{ ...row, role: 'god' }], {}], [[], { choice: { state: 'not_chosen', path: '//evil.test' } }]]) {
    Object.assign(world, { organizations, sharing, errors: [] });
    assert.deepEqual([(await signIn(app)).status, world.errors], [503, ['organization_malformed']]);
  }
  const plain = kit(); world.calls = [];
  assert(!('organization' in await session(plain, await signIn(plain))) && !world.calls.includes('/v1/my-organizations'), 'nothing is read unless the app asks');
  assert.throws(() => kit({ organization: true }), TypeError);
});

test('with a private key, every token request proves the app', async () => {
  await signIn(kit({ privateKey: appKey.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
  const { payload, protectedHeader } = await jwtVerify(world.tokenRequest.get('client_assertion'), appKey.publicKey, { issuer: clientId, subject: clientId, audience: issuer });
  assert.equal(payload.exp - payload.iat, 60);
  assert.match(protectedHeader.kid, /^[A-Za-z0-9_-]{43}$/);
  const bad = await signIn(kit({ privateKey: 'not a key' }));
  assert.deepEqual([bad.status, world.errors.at(-1)], [500, 'private_key_unusable']);
});

test('a failure in the app is reported without its text, and unsafe settings are refused at the start', async () => {
  const response = await signIn(kit({ onSignIn: () => { throw new Error('database password'); } }));
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /database/);
  for (const bad of [{ cookieSecret: 'short' }, { issuer: 'http://id.test/realms/one' }, { origin: 'https://app.test/path' }, { clientId: 'A B' }, { callbackPath: '//evil.test' }]) assert.throws(() => kit(bad), TypeError);
  for (const path of ['//evil.test', '/\\evil.test', 'https://evil.test', '/a\nb', null, '/..//evil.test']) assert.equal(new URL(localPath(path), origin).origin, origin);
  assert.equal(localPath('/a?b=1#c'), '/a?b=1#c');
});

test('a fresh sign-in is asked for and proved by the signed time, not by the address', async () => {
  const details = [], app = kit({ onSignIn: (...given) => { details.push(given[2]); } });
  const fresh = async () => {
    const { query, cookie } = await start(app, '/auth/sign-in?fresh=1');
    assert.deepEqual([query.get('prompt'), query.get('max_age')], ['login', '0']);
    return app.callback(request(`/auth/callback?code=c&state=${query.get('state')}`, cookie));
  };
  const at = Math.floor(clock / 1000);
  world.id = { auth_time: at };
  const good = await fresh();
  assert.deepEqual([good.status, (await session(app, good)).signedInAt], [303, new Date(at * 1000)]);
  for (const id of [{ auth_time: at - 60 }, {}, { auth_time: String(at) }]) {
    Object.assign(world, { id, calls: [], errors: [] });
    const refused = await fresh();
    assert.deepEqual([refused.status, world.errors, cookieOf(refused, '__Host-al-session'), world.calls.includes('/v1/application-entry')], [400, ['sign_in_not_fresh'], '', false], JSON.stringify(id));
  }
  world.id = { auth_time: at - 60 };
  assert.deepEqual((await session(app, await signIn(app))).signedInAt, new Date((at - 60) * 1000), 'an ordinary sign-in may be older, and says so');
  world.id = {}; assert.equal((await session(app, await signIn(app))).signedInAt, null);
  assert.deepEqual(details.map(item => item.fresh), [true, false, false]);
  const both = (await start(app, '/auth/sign-in?fresh=1&create=1')).query, plain = (await start(app)).query;
  assert.deepEqual([both.get('prompt'), both.get('max_age'), plain.has('prompt'), plain.has('max_age')], ['create', '0', false, false]);
});

test('a shopper who typed an address finds it filled in; it is only a suggestion', async () => {
  const app = kit(), hint = async (email, path = '/auth/sign-in?create=1&email=other@example.test') => new URL((await app.signIn(request(path), { email })).headers.get('location')).searchParams;
  const filled = await hint('ama@example.test');
  assert.deepEqual([filled.get('prompt'), filled.get('login_hint')], ['create', 'ama@example.test']);
  for (const wrong of [undefined, null, '', 'ama', 'a b@example.test', `${'a'.repeat(250)}@example.test`, ['ama@example.test']]) assert.equal((await hint(wrong)).has('login_hint'), false, String(wrong));
});

test('a new person has half an hour to open the email and come back', async () => {
  const app = kit(), { query, cookie } = await start(app, '/auth/sign-in?create=1'), back = () => app.callback(request(`/auth/callback?code=c&state=${query.get('state')}`, cookie));
  clock += 29 * 60_000; assert.equal((await back()).status, 303);
  clock += 2 * 60_000; assert.equal((await back()).status, 400);
});

test('apps on one host name keep their cookies apart', async () => {
  const shop = { cookieName: 'shop', cookiePath: '/shop', callbackPath: '/shop/auth/callback' }, app = kit(shop), { query, headers } = await start(app);
  assert.match(headers.getSetCookie()[0], /^__Secure-shop-flow=.*; Path=\/shop; HttpOnly; SameSite=Lax; Max-Age=1800; Secure$/);
  const response = await app.callback(request(`/shop/auth/callback?code=c&state=${query.get('state')}`, cookieOf({ headers }, '__Secure-shop-flow')));
  assert.deepEqual(response.headers.getSetCookie().map(item => /Path=\/shop;/.test(item)), [true, true]);
  const cookie = cookieOf(response, app.sessionCookie);
  assert.equal(app.sessionCookie, '__Secure-shop-session');
  assert.equal((await app.session(request('/shop', cookie))).state, 'active');
  assert.equal((await kit().session(request('/shop', cookie))).state, 'signed-out', 'the app on the whole host does not read it');
  for (const bad of [{ ...shop, cookiePath: '/shop/' }, { ...shop, cookiePath: '/other' }, { ...shop, cookiePath: '/shop; Domain=evil.test' }, { ...shop, cookiePath: '/a/../shop' }, { cookieName: 'A b' }, { cookieName: '' }]) assert.throws(() => kit(bad), TypeError, JSON.stringify(bad));
});

const connecting = async (app, account = 'session-1:user-1') => {
  const response = await app.connect(request('/account/connect'), { account, confirmPath: '/account/connect' }), query = new URL(response.headers.get('location')).searchParams;
  world.nonce = query.get('nonce'); world.id = { auth_time: Math.floor(clock / 1000), ...world.id };
  return { query, back: await app.callback(request(`/auth/callback?code=c&state=${query.get('state')}`, cookieOf(response, '__Host-al-flow'))) };
};
const confirm = (app, cookie, options, init = {}) => app.finishConnection(request('/account/connect', cookie, { method: 'POST', headers: { origin }, ...init }), { account: 'session-1:user-1', ...options });

test('an account the app already has is connected only after a fresh sign-in and a yes', async () => {
  let signedIn = 0; const saved = [], app = kit({ onSignIn: () => { signedIn++; } }), { query, back } = await connecting(app);
  assert.deepEqual([query.get('prompt'), query.get('max_age')], ['login', '0']);
  assert.equal(back.headers.get('location'), `${origin}/account/connect`);
  const cookie = cookieOf(back, '__Host-al-connect');
  assert.deepEqual([signedIn, cookieOf(back, '__Host-al-session'), (await app.sessionFrom(cookie.slice(cookie.indexOf('=') + 1))).state], [0, '', 'signed-out'], 'nobody is signed in yet');
  const waiting = await app.pendingConnection(request('/', cookie), { account: 'session-1:user-1' });
  assert.deepEqual([waiting.person.id, waiting.person.email], [personId, 'a@b.test']);
  const done = await confirm(app, cookie, { returnTo: '/account', save: person => { saved.push(person.id); return { user: 'user-1' }; } });
  assert.deepEqual([done.status, done.headers.get('location'), saved], [303, `${origin}/account`, [personId]]);
  assert(done.headers.getSetCookie().some(item => /^__Host-al-connect=;.*Max-Age=0/.test(item)));
  const current = await session(app, done);
  assert.deepEqual([current.state, current.data], ['active', { user: 'user-1' }]);
});

test('another user, another sign-in, another site or a late answer connects nothing', async () => {
  const app = kit(), { back } = await connecting(app), cookie = cookieOf(back, '__Host-al-connect'), save = () => assert.fail('nothing may be saved');
  for (const account of ['session-1:user-2', 'session-2:user-1']) {
    assert.equal(await app.pendingConnection(request('/', cookie), { account }), null);
    assert.equal((await confirm(app, cookie, { account, save })).status, 400);
  }
  assert.equal((await confirm(app, cookie, { save }, { headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal((await app.finishConnection(request('/', cookie), { account: 'session-1:user-1', save })).status, 405);
  assert.equal((await confirm(app, '', { save })).status, 400);
  clock += 31_000; world.active = false;
  assert.equal((await confirm(app, cookie, { save })).status, 401, 'the AccessLobby session ended while the page was open');
  world.active = true; clock += 570_000;
  assert.equal((await confirm(kit(), cookie, { save })).status, 400, 'after ten minutes the person starts again');
  await assert.rejects(app.connect(request('/'), { account: '', confirmPath: '/x' }), TypeError);
  await assert.rejects(app.connect(request('/'), { account: 'a', confirmPath: 'https://evil.test' }), TypeError);
});

test('an old sign-in or a refused entry never reaches the page that asks', async () => {
  world.id = { auth_time: Math.floor(clock / 1000) - 60 };
  let { back } = await connecting(kit());
  assert.deepEqual([back.status, world.errors, cookieOf(back, '__Host-al-connect')], [400, ['sign_in_not_fresh'], '']);
  world.id = {}; world.entry = [403, 'application_entry_denied'];
  ({ back } = await connecting(kit()));
  assert.deepEqual([back.status, cookieOf(back, '__Host-al-connect')], [403, '']);
});

test('a person or user with another link gets a clear answer and no session', async () => {
  const app = kit(), { back } = await connecting(app);
  const response = await confirm(app, cookieOf(back, '__Host-al-connect'), { save: () => { throw new SignInError('already_connected', 'link_exists'); } });
  assert.deepEqual([response.status, world.errors, cookieOf(response, '__Host-al-session')], [409, ['link_exists'], '']);
  assert.match(await response.text(), /already connected/);
});
