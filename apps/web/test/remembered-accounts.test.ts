import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NextRequest, NextResponse } from 'next/server';
import { POST as forget } from '../app/accounts/forget/route';
import { POST as logout } from '../app/auth/logout/route';
import { POST as switchRoute } from '../app/auth/switch/route';
import { accountsHref, switchReturn } from '../lib/account-links';
import { returnToApplication } from '../lib/entry-requests';
import { accountLoginReturn } from '../lib/auth-return';
import { seal, unseal } from '../lib/oidc';
import { accountFromToken, handleFor, readRememberedAccounts, rememberAccount, rememberedAccountSeconds, writeRememberedAccounts, type RememberedAccount } from '../lib/remembered-accounts';

const site = 'http://localhost:3000', issuer = 'https://iam.example.test/realms/accesslobby';
const environment = { WEB_BASE_URL: site, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web', API_INTERNAL_URL: 'http://api.test', SESSION_SECRET: Buffer.alloc(32, 3).toString('base64url') };
const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]])), oldFetch = globalThis.fetch;
before(() => { Object.assign(process.env, environment); });
after(() => { globalThis.fetch = oldFetch; for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

const claims = { ama: { name: 'Ama Mensah', email: 'ama@example.test' }, kofi: { name: 'Kofi Boateng', email: 'kofi@example.test' } };
const token = (who: keyof typeof claims) => `h.${Buffer.from(JSON.stringify({ sub: who, sid: `session-${who}`, ...claims[who] })).toString('base64url')}.s`;
const jar = async (write: (response: NextResponse) => Promise<void>) => { const response = new NextResponse(); await write(response); return response.cookies.get('al-accounts')?.value; };
async function remembered(...people: (keyof typeof claims)[]) {
  let cookie: string | undefined;
  for (const who of people) cookie = await jar(response => rememberAccount(response, cookie, who, claims[who]));
  return cookie!;
}

type Call = { url: string; method: string; authorization: string | null };
/** The API's record and the sign-in service, with the answers one test wants. */
function services(answers: { record?: number; end?: number; discovery?: number } = {}) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization') });
    if (url.endsWith('/openid-configuration')) return answers.discovery ? new Response('', { status: answers.discovery }) : Response.json({ issuer,
      authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/certs`, end_session_endpoint: `${issuer}/logout` });
    if (url === 'http://api.test/v1/session/end') return answers.record ? Response.json({ error: 'refused' }, { status: answers.record }) :
      Response.json({ contract: 'accesslobby.browser-session.v0.1', ended: true });
    if (url.startsWith(`${issuer}/account/sessions/`)) return new Response(null, { status: answers.end ?? 204 });
    throw new Error(`Unexpected request ${url}`);
  }) as typeof fetch;
  return { calls, ended: () => calls.filter(call => call.method !== 'GET').map(call => call.url) };
}
const post = (path: string, body: Record<string, string>, cookies: Record<string, string | undefined>, origin = site) => new NextRequest(site + path, { method: 'POST',
  headers: { origin, 'content-type': 'application/x-www-form-urlencoded', cookie: Object.entries(cookies).filter(([, value]) => value).map(([name, value]) => `${name}=${value}`).join('; ') },
  body: new URLSearchParams(body).toString() });
const switchAccount = async (request: NextRequest) => await switchRoute(request) as NextResponse;
const signedIn = (who: keyof typeof claims) => seal({ accessToken: token(who) }, 300);

test('the list holds names and addresses only, newest first, and an account once', async () => {
  const cookie = await remembered('ama', 'kofi', 'ama'), list = await readRememberedAccounts(cookie);
  assert.deepEqual(list.map(item => item.email), ['ama@example.test', 'kofi@example.test']);
  assert.deepEqual(Object.keys(list[0]!).sort(), ['email', 'handle', 'name', 'usedAt']);
  const stored = JSON.stringify(await unseal(cookie));
  for (const secret of ['"ama"', 'session-ama', 'accessToken']) assert(!stored.includes(secret));
  // A changed address replaces the old line instead of adding a second one.
  const changed = await jar(response => rememberAccount(response, cookie, 'ama', { name: 'Ama Mensah', email: 'new@example.test' }));
  assert.deepEqual((await readRememberedAccounts(changed)).map(item => item.email), ['new@example.test', 'kofi@example.test']);
});

test('at most five accounts, for 30 days, in a cookie a browser keeps', async () => {
  const long = (index: number): RememberedAccount => ({ handle: handleFor(`person-${index}`), name: '名'.repeat(80), email: `${index}${'a'.repeat(240)}@x.test`, usedAt: Math.floor(Date.now() / 1000) });
  const cookie = await jar(response => writeRememberedAccounts(response, [0, 1, 2, 3, 4].map(long)));
  assert(cookie!.length <= 3800);
  assert((await readRememberedAccounts(cookie)).length >= 1);
  let many: string | undefined;
  for (let index = 0; index < 7; index++) many = await jar(response => rememberAccount(response, many, `p${index}`, { email: `p${index}@example.test` }));
  assert.deepEqual((await readRememberedAccounts(many)).map(item => item.email), [6, 5, 4, 3, 2].map(index => `p${index}@example.test`));
  assert.deepEqual(await readRememberedAccounts(many, Date.now() + rememberedAccountSeconds * 1000 + 1000), []);
  for (const other of [undefined, 'broken', await signedIn('ama')]) assert.deepEqual(await readRememberedAccounts(other), []);
});

test('an unusable name or address is never shown or sent', async () => {
  const response = new NextResponse();
  await rememberAccount(response, undefined, 'x', { name: 'A\u202eB', email: 'two words@example.test', preferred_username: 'olduser' });
  const [entry] = await readRememberedAccounts(response.cookies.get('al-accounts')!.value);
  assert.equal(entry!.name, null); assert.equal(entry!.email, 'olduser');
  assert.equal(accountFromToken('not-a-token'), null);
});

test('switching ends the current sign-in everywhere first, then opens sign-in for the chosen account', async () => {
  const seen = services(), list = await remembered('kofi', 'ama');
  const response = await switchAccount(post('/auth/switch', { account: handleFor('kofi'), returnTo: '/security' }, { 'al-session': await signedIn('ama'), 'al-accounts': list }));
  assert.equal(response.status, 303);
  const target = new URL(response.headers.get('location')!);
  assert.equal(target.origin + target.pathname, `${issuer}/auth`);
  assert.equal(target.searchParams.get('prompt'), 'login'); assert.equal(target.searchParams.get('login_hint'), 'kofi@example.test');
  assert.deepEqual(seen.ended(), ['http://api.test/v1/session/end', `${issuer}/account/sessions/session-ama`]);
  assert(seen.calls.filter(call => call.method !== 'GET').every(call => call.authorization === `Bearer ${token('ama')}`));
  assert.equal(response.cookies.get('al-session')?.value, ''); assert.equal(response.cookies.get('al-context')?.value, '');
  assert.equal((await unseal(response.cookies.get('al-flow')!.value)).returnTo, '/security');
  assert.equal(response.cookies.get('al-accounts'), undefined, 'the list changes only after a finished sign-in');
});

test('when the ending cannot be recorded nothing changes and the person is told', async () => {
  for (const answers of [{ record: 503 }, { discovery: 503 }]) {
    const seen = services(answers);
    const response = await switchAccount(post('/auth/switch', { account: 'other', returnTo: '/security' }, { 'al-session': await signedIn('ama') }));
    assert.equal(response.headers.get('location'), `${site}/accounts?returnTo=%2Fsecurity&notice=not_switched`);
    assert.equal(response.headers.get('set-cookie'), null);
    assert(!seen.ended().some(url => url.includes('/account/sessions/')));
  }
});

test('a restricted or already ended account can still leave, and a failed second step still reaches sign-in', async () => {
  for (const answers of [{ record: 403 }, { record: 401 }, { end: 500 }]) {
    const seen = services(answers);
    const response = await switchAccount(post('/auth/switch', { account: 'other' }, { 'al-session': await signedIn('ama') }));
    const target = new URL(response.headers.get('location')!);
    assert.equal(target.searchParams.get('prompt'), 'login'); assert.equal(target.searchParams.has('login_hint'), false);
    assert.equal(seen.ended().length, 2); assert.equal(response.cookies.get('al-session')?.value, '');
  }
});

test('choosing the signed-in account, an unknown one or no session ends nothing', async () => {
  const list = await remembered('kofi', 'ama');
  let seen = services();
  let response = await switchAccount(post('/auth/switch', { account: handleFor('ama') }, { 'al-session': await signedIn('ama'), 'al-accounts': list }));
  assert.equal(response.headers.get('location'), `${site}/account`); assert.deepEqual(seen.calls, []);
  response = await switchAccount(post('/auth/switch', { account: handleFor('stranger') }, { 'al-session': await signedIn('ama'), 'al-accounts': list }));
  assert.equal(response.headers.get('location'), `${site}/accounts?notice=not_remembered`); assert.deepEqual(seen.calls, []);
  seen = services();
  response = await switchAccount(post('/auth/switch', { account: handleFor('ama') }, { 'al-accounts': list }));
  assert.equal(new URL(response.headers.get('location')!).searchParams.get('login_hint'), 'ama@example.test'); assert.deepEqual(seen.ended(), []);
});

test('another website cannot switch or forget, and no address comes from the form', async () => {
  const seen = services(), cookies = { 'al-session': await signedIn('ama') };
  assert.equal((await switchAccount(post('/auth/switch', { account: 'other' }, cookies, 'https://evil.test'))).status, 403);
  assert.equal((await forget(post('/accounts/forget', { account: 'others' }, cookies, 'https://evil.test'))).status, 403);
  for (const body of [{}, { account: 'other', returnTo: 'https://evil.test' }, { account: 'other', returnTo: '/accounts' }, { account: 'other', client_id: '../x' }] as Record<string, string>[]) {
    assert.equal((await switchAccount(post('/auth/switch', body, cookies))).status, 400);
  }
  assert.deepEqual(seen.calls, []);
});

test('an app that opened the list gets the person back through its registered entry', async () => {
  services();
  const response = await switchAccount(post('/auth/switch', { account: 'other', client_id: 'sample-shop' }, {}));
  assert.equal((await unseal(response.cookies.get('al-flow')!.value)).returnTo, '/apps/open/sample-shop');
});

test('removing accounts keeps the signed-in one; signing out can forget it', async () => {
  const list = await remembered('kofi', 'ama'), cookies = { 'al-session': await signedIn('ama'), 'al-accounts': list };
  const left = async (response: Response) => (await readRememberedAccounts((response as NextResponse).cookies.get('al-accounts')?.value)).map(item => item.email);
  assert.deepEqual(await left(await forget(post('/accounts/forget', { account: handleFor('kofi') }, cookies))), ['ama@example.test']);
  assert.deepEqual(await left(await forget(post('/accounts/forget', { account: 'others' }, cookies))), ['ama@example.test']);
  assert.deepEqual(await left(await logout(post('/auth/logout', { scope: 'current', forget: 'yes' }, cookies))), ['kofi@example.test']);
  const plain = await logout(post('/auth/logout', { scope: 'current' }, cookies)) as NextResponse;
  assert.equal(plain.cookies.get('al-accounts'), undefined);
});

test('the list opens again after a quiet sign-in, only with an address this website made', () => {
  for (const page of ['/accounts', '/accounts?client_id=sample-shop', '/accounts?returnTo=%2Fsecurity', '/apps/open/sample-shop']) assert.equal(accountLoginReturn(page), page);
  for (const page of ['/accounts?client_id=', '/accounts?client_id=a&x=1', '/accounts?client_id=a\n', '/accounts?returnTo=https%3A%2F%2Fevil.test', '/accounts?returnTo=%2Faccounts', '/accounts?returnTo=/security', '/apps/open/A']) {
    assert.equal(accountLoginReturn(page), null, page);
  }
  assert.equal(accountsHref('/admin/people'), '/accounts?returnTo=%2Fadmin%2Fpeople');
  assert.equal(accountsHref('//evil.test'), '/accounts'); assert.equal(switchReturn('/accounts?client_id=a'), null);
});

test('after a switch the person returns to the app, also when it is hidden, or reads why not', () => {
  const app = { application: { clientId: 'sample-shop', name: 'Sample shop' }, personId: '11111111-1111-4111-8111-111111111111' };
  assert.equal(returnToApplication({ ...app, state: 'open', launchUrl: 'https://shop.example.test/intl' }), 'https://shop.example.test/intl');
  for (const launchUrl of [null, 'http://shop.example.test/', 'https://shop.example.test/?next=x']) assert.equal(returnToApplication({ ...app, state: 'open', launchUrl }), '/apps');
  assert.equal(returnToApplication({ ...app, state: 'can_ask' }), '/apps/enter/sample-shop'); assert.equal(returnToApplication({ ...app, state: 'closed' }), '/apps/enter/sample-shop');
});
