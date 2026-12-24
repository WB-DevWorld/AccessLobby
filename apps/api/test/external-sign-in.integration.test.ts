import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { jwtVerify } from 'jose';
import { auditExternalPrivacy, type ExternalExposure } from '../src/external-privacy.js';
import { requestAppSignOut } from '../src/external-session-endings.js';
import { externalSignIn } from '../src/external-sign-in.js';
import { externalFixture as fixture } from './external-sign-in-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };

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

test('work details leave only when asked for and allowed, and end as soon as they no longer stand', live, () => fixture(async f => {
  const app = await f.app((await f.organizations.create(f.owner, 'Seller')).id), browser = f.browser();
  const work = { organization: 'Accra Clinic', role: 'member', workspace: 'clinic-7' };
  f.permissions.set(app.id, { state: 'allowed', name: false, email: false, work });
  assert.deepEqual(Object.keys((await f.complete(app, await browser.signIn(app))).userInfo), ['sub']);
  const seen = await f.complete(app, await browser.signIn(app, { scope: 'openid work' }));
  assert.deepEqual(seen.userInfo.accesslobby_work, work);
  assert(!('accesslobby_work' in seen.idToken));
  f.permissions.set(app.id, { state: 'allowed', name: false, email: false, work: null });
  assert.deepEqual(Object.keys(await (await f.userinfo(seen.accessToken)).json() as object), ['sub']);
  f.permissions.set(app.id, { state: 'organization_ended', name: false, email: false, work: null });
  assert.equal((await f.userinfo(seen.accessToken)).status, 401);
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

test('stopping one app tells only that app, and an app that is down is tried again', live, () => fixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const [app, other] = [await f.app(company), await f.app(company)], browser = f.browser();
  f.allow(app.id); f.allow(other.id);
  const seen = await f.complete(app, await browser.signIn(app));
  await f.complete(other, await browser.signIn(other));
  assert.deepEqual(await f.endings.run(), { told: 0, failed: 0 });
  const person = (await f.db.pool.query<{ person_id: string }>('SELECT person_id FROM iam_subject_links WHERE subject=$1', [f.ama.subject])).rows[0]!.person_id;
  const stop = async () => { const db = await f.db.pool.connect(); try { await requestAppSignOut(db, person, app.id); } finally { db.release(); } };
  const left = async () => (await f.db.pool.query('SELECT 1 FROM external_session_endings')).rowCount;
  await stop();
  f.down.add(app.clientId);
  assert.deepEqual(await f.endings.run(), { told: 0, failed: 1 });
  assert.equal(await left(), 1);
  assert.deepEqual(await f.endings.run(), { told: 0, failed: 0 }, 'not again at once');
  f.down.clear();
  assert.deepEqual(await f.endings.run(Date.now() + 31_000), { told: 1, failed: 0 });
  assert.equal(await left(), 0);
  assert.deepEqual([...f.ended.keys()], [app.clientId]);
  assert.equal((await jwtVerify(f.ended.get(app.clientId)!, f.keys, { audience: app.clientId })).payload.sid, seen.idToken.sid);
  // Signing in again gets a new session number, and an old request cannot end it.
  await stop();
  assert.notEqual((await f.complete(app, await browser.signIn(app))).idToken.sid, seen.idToken.sid);
  assert.deepEqual(await f.endings.run(), { told: 0, failed: 0 });
}));

test('when AccessLobby signs a person out or suspends them, every app in that browser is told', live, () => fixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const apps = [await f.app(company), await f.app(company)], browser = f.browser(), elsewhere = f.browser();
  for (const app of apps) { f.allow(app.id); await f.complete(app, await browser.signIn(app)); }
  const send = (token: string) => fetch(`${f.service.origin}/accesslobby-signed-out`, { method: 'POST', body: new URLSearchParams({ logout_token: token }) });
  assert.equal((await send('forged')).status, 400);
  assert.equal((await send(await f.signedOutMessage!(f.ama.sid, { nonce: 'x' }))).status, 400);
  assert.equal((await send(await f.signedOutMessage!('another-session'))).status, 200);
  assert.deepEqual(await f.endings.run(), { told: 0, failed: 0 });
  assert.equal((await send(await f.signedOutMessage!(f.ama.sid))).status, 200);
  assert.deepEqual(await f.endings.run(), { told: 2, failed: 0 });
  assert.equal((await f.db.pool.query('SELECT 1 FROM external_session_endings')).rowCount, 0);
  f.ended.clear();
  await f.complete(apps[0]!, await elsewhere.signIn(apps[0]!));
  await f.db.pool.query("UPDATE persons SET status='suspended' WHERE id=(SELECT person_id FROM iam_subject_links WHERE subject=$1)", [f.ama.subject]);
  assert.deepEqual(await f.endings.run(), { told: 1, failed: 0 });
  const { payload } = await jwtVerify(f.ended.get(apps[0]!.clientId)!, f.keys, { audience: apps[0]!.clientId });
  // The company learns that the sign-in ended, never why.
  assert.deepEqual(Object.keys(payload).sort(), ['aud', 'events', 'exp', 'iat', 'iss', 'jti', 'sid', 'sub']);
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

test('an app that never answers cannot hold up the sign-out notices of others (EXT-003)', live, () => fixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const [stuck, other] = [await f.app(company), await f.app(company)], ended = randomUUID();
  await f.db.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [ended]);
  for (const app of [stuck, other]) await f.identities.subjectFor(ended, app.id);
  await f.db.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [ended]);
  // 250 browsers of the silent app are older than the one browser of the other app.
  const session = (clientId: string, n: number, minutes: number) => f.db.pool.query(`INSERT INTO external_sign_in_state(model,id_hash,payload,expires_at)
    SELECT 'Session',encode(sha256(($2||i)::bytea),'hex'),jsonb_build_object('accountId',$1::text,'loginTs',1,'authorizations',jsonb_build_object($2::text,jsonb_build_object('sid','sid-'||i))),
      clock_timestamp()+make_interval(mins=>$4) FROM generate_series(1,$3::int) i`, [ended, clientId, n, minutes]);
  await session(stuck.clientId, 250, 60);
  await session(other.clientId, 1, 600);
  f.down.add(stuck.clientId);
  assert.deepEqual(await f.endings.run(), { told: 1, failed: 20 });
  assert(f.ended.has(other.clientId));
  // The next pass tries the silent app's other browsers, not the same ones again.
  assert.deepEqual(await f.endings.run(), { told: 0, failed: 20 });
}));

test('published addresses are the service’s own, whatever name a request carries', live, () => fixture(async f => {
  const url = new URL(f.service.origin);
  const text = await new Promise<string>((resolve, reject) => {
    get({ host: url.hostname, port: url.port, path: '/.well-known/openid-configuration', headers: { host: 'evil.example.test', 'x-forwarded-host': 'evil.example.test', 'x-forwarded-proto': 'https' } }, response => {
      let body = '';
      response.on('data', chunk => { body += String(chunk); }).on('end', () => resolve(body));
    }).on('error', reject);
  });
  const document = JSON.parse(text) as Record<string, unknown>;
  assert.equal(document.token_endpoint, `${f.service.origin}/token`);
  assert(!text.includes('evil.example.test'));
}));

test('a sign-out address that leads inside our own network gets nothing', live, () => fixture(async f => {
  const app = await f.app((await f.organizations.create(f.owner, 'Seller')).id), browser = f.browser();
  f.allow(app.id);
  await f.complete(app, await browser.signIn(app));
  let reached = 0;
  const inside = createServer((_request, response) => { reached++; response.writeHead(200).end(); });
  await new Promise<void>(resolve => inside.listen(0, '127.0.0.1', resolve));
  try {
    const port = (inside.address() as AddressInfo).port, jwk = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
    await f.db.pool.query('UPDATE applications SET backchannel_logout_uri=$2 WHERE id=$1', [app.id, `http://localhost:${port}/ended`]);
    await f.db.pool.query("UPDATE persons SET status='suspended' WHERE id=(SELECT person_id FROM iam_subject_links WHERE subject=$1)", [f.ama.subject]);
    // As the service runs it: with the real way out, not the fixture's.
    const real = externalSignIn(f.db.pool, { issuer: 'https://outside.example.test', jwks: { keys: [{ ...jwk, kid: 'k', alg: 'RS256', use: 'sig' } as never] }, cookieKeys: ['c'.repeat(64)],
      upstream: { issuer: 'https://iam.example.test/realms/test', clientId: 'accesslobby-external' }, release: async () => ({ state: 'allowed', name: false, email: false }), permissionUrl: () => '' });
    assert.deepEqual(await real.endings.run(), { told: 0, failed: 1 });
    assert.equal(reached, 0);
  } finally { inside.close(); inside.closeAllConnections(); }
}));
