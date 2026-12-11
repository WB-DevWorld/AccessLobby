import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import type { AuthenticatedSubject } from '../src/auth.js';
import type { Identity } from '../src/identity.js';
import { PeerSessionError, PeerSessions } from '../src/peer-sessions.js';
import {
  DEFAULT_REQUEST_BUDGET_CONFIG, RequestBudgets, type RequestBudgetClass,
} from '../src/request-budget.js';
import {
  attemptCapability, authenticateBearer, sendRejection, type BearerAuthenticationResult, type Rejection,
} from '../src/request-budget-gate.js';
import { openIsolatedDatabase } from './isolated-database.js';

const PROXY = '10.0.0.5';       // Traefik or the web BFF: every caller shares this socket.
const OTHER_SOCKET = '10.0.0.6';
const ISSUER = 'https://issuer.example/realms/accesslobby';
const PERSON = 'b0000000-0000-4000-8000-000000000001';
const OTHER_PERSON = 'b0000000-0000-4000-8000-000000000002';

function budgets(limits: Partial<Record<RequestBudgetClass, { capacity: number; refillPerMinute: number }>>) {
  let now = 0;
  const value = new RequestBudgets({ ...DEFAULT_REQUEST_BUDGET_CONFIG, maxBucketsPerClass: 16,
    limits: { ...DEFAULT_REQUEST_BUDGET_CONFIG.limits, ...limits } }, { now: () => now });
  return { budgets: value, at: (ms: number) => { now = ms; } };
}

/** A real RS256 issuer: forged or junk bearers fail actual signature verification. */
async function issuerFixture() {
  const keys = await generateKeyPair('RS256');
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(keys.publicKey), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  const forged = await generateKeyPair('RS256');
  const sign = (sub: string, key = keys.privateKey, claims: Record<string, unknown> = {}) =>
    new SignJWT({ azp: 'accesslobby-web', sid: randomUUID(), ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISSUER).setSubject(sub).setAudience('accesslobby-api').setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + 300).sign(key);
  const verifyToken = async (token: string): Promise<AuthenticatedSubject> => {
    const { payload } = await jwtVerify(token, jwks, { issuer: ISSUER, audience: 'accesslobby-api', algorithms: ['RS256'] });
    return { issuer: ISSUER, subject: payload.sub!, client: payload.azp as string,
      ...(typeof payload.sid === 'string' ? { sid: payload.sid } : {}), issuedAt: payload.iat, expiresAt: payload.exp };
  };
  return { sign, forgedKey: forged.privateKey, verifyToken };
}

function people(entries: Record<string, Identity>) {
  let resolutions = 0;
  return { resolve: async (actor: AuthenticatedSubject) => {
    resolutions++;
    const person = entries[actor.subject];
    if (!person) throw new Error('unexpected subject');
    return person;
  }, resolutions: () => resolutions };
}

function rejected(result: BearerAuthenticationResult, rejection: Rejection) {
  assert.equal(result.ok, false);
  if (!result.ok) assert.deepEqual(result.rejection, rejection);
}
const tooMany = (seconds: number) => ({ status: 429, error: 'request_budget_exceeded', retryAfterSeconds: seconds });

test('an invalid-bearer flood from a shared socket gets 429 but valid people on that socket still sign in', async () => {
  const issuer = await issuerFixture(), f = budgets({ 'auth-resolution': { capacity: 3, refillPerMinute: 1 } });
  const directory = people({ alice: { id: PERSON, status: 'active' }, bob: { id: OTHER_PERSON, status: 'active' } });
  const deps = { budgets: f.budgets, verifyToken: issuer.verifyToken, isUnavailable: () => false,
    resolve: directory.resolve, isRevoked: async () => false };
  const request = (authorization: string | undefined, serverRemoteAddress = PROXY) => authenticateBearer(deps,
    { authorization, serverRemoteAddress, charge: subject => f.budgets.decidePrivate('private-read', subject) });
  const forged = await issuer.sign('alice', issuer.forgedKey);
  for (const junk of ['junk', 'a.b.c', forged]) rejected(await request(`Bearer ${junk}`), { status: 401, error: 'unauthorized' });
  for (let index = 0; index < 20; index++) rejected(await request('Bearer junk-' + index), tooMany(60));
  assert.equal(directory.resolutions(), 0, 'Failed bearers never reach identity resolution');
  // Same shared socket, valid signatures: never charged to the drained failure bucket.
  for (const sub of ['alice', 'bob', 'alice']) {
    const result = await request(`Bearer ${await issuer.sign(sub)}`);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.person.id, sub === 'alice' ? PERSON : OTHER_PERSON);
  }
  // Missing or non-bearer headers stay an uncharged 401, as before.
  rejected(await request(undefined), { status: 401, error: 'unauthorized' });
  rejected(await request('Basic x'), { status: 401, error: 'unauthorized' });
  // Another socket keeps its own failure bucket.
  rejected(await request('Bearer junk', OTHER_SOCKET), { status: 401, error: 'unauthorized' });
  // The failure bucket refills: one more ordinary 401 after a minute.
  f.at(60_000);
  rejected(await request('Bearer junk'), { status: 401, error: 'unauthorized' });
  rejected(await request('Bearer junk'), tooMany(60));
});

test('one heavy signed-in person exhausts only their own private allowance, not sign-in for others', async () => {
  const issuer = await issuerFixture();
  const f = budgets({ 'private-read': { capacity: 3, refillPerMinute: 1 }, 'auth-resolution': { capacity: 1, refillPerMinute: 1 } });
  const directory = people({ alice: { id: PERSON, status: 'active' }, bob: { id: OTHER_PERSON, status: 'active' } });
  const deps = { budgets: f.budgets, verifyToken: issuer.verifyToken, isUnavailable: () => false, resolve: directory.resolve };
  const request = (authorization: string) => authenticateBearer(deps,
    { authorization, serverRemoteAddress: PROXY, charge: subject => f.budgets.decidePrivate('private-read', subject) });
  const alice = `Bearer ${await issuer.sign('alice')}`;
  for (let index = 0; index < 3; index++) assert.equal((await request(alice)).ok, true);
  for (let index = 0; index < 50; index++) rejected(await request(alice), tooMany(60));
  // The per-person budget applies; the other person on the same socket is unaffected.
  assert.equal((await request(`Bearer ${await issuer.sign('bob')}`)).ok, true);
  // Neither the over-budget person nor the valid sign-in spent the socket failure bucket.
  rejected(await request('Bearer junk'), { status: 401, error: 'unauthorized' });
  rejected(await request('Bearer junk'), tooMany(60));
  assert.equal((await request(`Bearer ${await issuer.sign('bob')}`)).ok, true);
});

test('wrong client, missing or ended session and suspended person are failures charged to the socket', async () => {
  const issuer = await issuerFixture(), f = budgets({ 'auth-resolution': { capacity: 5, refillPerMinute: 1 } });
  const directory = people({ alice: { id: PERSON, status: 'active', sessionNotBefore: Math.floor(Date.now() / 1000) + 60 },
    bob: { id: OTHER_PERSON, status: 'suspended' }, carol: { id: PERSON, status: 'active' } });
  const revoked = new Set<string>();
  const deps = { budgets: f.budgets, verifyToken: issuer.verifyToken, isUnavailable: () => false,
    resolve: directory.resolve, isRevoked: async (_issuer: string, sid: string) => revoked.has(sid) };
  const charge = (subject: { personId: string; clientId: string }) => f.budgets.decidePrivate('private-read', subject);
  const request = async (token: string, firstParty = false) => authenticateBearer(deps,
    { authorization: `Bearer ${token}`, serverRemoteAddress: PROXY, firstParty, charge });
  rejected(await request(await issuer.sign('carol', undefined, { azp: 'peer-app' }), true), { status: 403, error: 'first_party_only' });
  rejected(await request(await issuer.sign('carol', undefined, { sid: undefined })), { status: 401, error: 'missing_session' });
  const ended = await issuer.sign('carol', undefined, { sid: 'ended-sid' }); revoked.add('ended-sid');
  rejected(await request(ended), { status: 401, error: 'session_ended' });
  rejected(await request(await issuer.sign('alice')), { status: 401, error: 'session_ended' });
  rejected(await request(await issuer.sign('bob')), { status: 403, error: 'identity_suspended' });
  rejected(await request(ended), tooMany(60));
  // A verified current person still passes on the same socket.
  assert.equal((await request(await issuer.sign('carol'))).ok, true);
});

test('dependency outages are 503 and uncharged; session-end requires a session and charges the verified table', async () => {
  const issuer = await issuerFixture();
  const f = budgets({ 'auth-resolution': { capacity: 1, refillPerMinute: 1 } });
  class Outage extends Error {}
  const directory = people({ alice: { id: PERSON, status: 'active' } });
  const outage = { budgets: f.budgets, verifyToken: async () => { throw new Outage(); },
    isUnavailable: (error: unknown) => error instanceof Outage, resolve: directory.resolve };
  for (let index = 0; index < 5; index++) {
    rejected(await authenticateBearer(outage, { authorization: 'Bearer x', serverRemoteAddress: PROXY,
      unavailableError: 'session_service_unavailable', charge: () => assert.fail('not verified') }),
    { status: 503, error: 'session_service_unavailable' });
  }
  const deps = { ...outage, verifyToken: issuer.verifyToken };
  const end = async (token: string) => authenticateBearer(deps, { authorization: `Bearer ${token}`, serverRemoteAddress: PROXY,
    requireSession: true, charge: subject => f.budgets.decideVerified('auth-resolution', subject) });
  rejected(await end(await issuer.sign('alice', undefined, { azp: 'peer-app', sid: undefined })), { status: 401, error: 'missing_session' });
  rejected(await end('junk'), tooMany(60));
  // The failure bucket is empty, yet one verified sign-out is admitted; the person's own allowance then applies.
  assert.equal((await end(await issuer.sign('alice'))).ok, true);
  rejected(await end(await issuer.sign('alice')), tooMany(60));
});

test('rejections write fixed no-store JSON and Retry-After only for a budget denial', () => {
  const written: Array<{ headers: Record<string, string>; status?: number; body?: unknown }> = [];
  const response = () => {
    const entry: { headers: Record<string, string>; status?: number; body?: unknown } = { headers: {} };
    written.push(entry);
    return { setHeader: (name: string, value: string) => { entry.headers[name] = value; },
      status(code: number) { entry.status = code; return this; }, json(body: unknown) { entry.body = body; } };
  };
  sendRejection(response(), { status: 429, error: 'request_budget_exceeded', retryAfterSeconds: 7 }, 'req-1');
  sendRejection(response(), { status: 401, error: 'unauthorized' }, 'req-2');
  assert.deepEqual(written, [
    { headers: { 'cache-control': 'no-store', 'retry-after': '7' }, status: 429, body: { error: 'request_budget_exceeded', requestId: 'req-1' } },
    { headers: { 'cache-control': 'no-store' }, status: 401, body: { error: 'unauthorized', requestId: 'req-2' } },
  ]);
});

test('capability: invalid receipts charge the socket, valid receipts charge only their person and client', async () => {
  const f = budgets({ capability: { capacity: 2, refillPerMinute: 1 } });
  const receipts: Record<string, { personId: string; clientId: string }> = {
    good: { personId: PERSON, clientId: 'peer-a' }, other: { personId: OTHER_PERSON, clientId: 'peer-a' },
    elsewhere: { personId: PERSON, clientId: 'peer-b' },
  };
  let policyWork = 0;
  const status = (receipt: string, client: string) => attemptCapability(f.budgets, PROXY, async admit => {
    const row = receipts[receipt];
    if (!row || row.clientId !== client) throw new PeerSessionError(401, 'invalid_peer_session');
    admit(row);
    policyWork++;
    if (receipt === 'other') throw new PeerSessionError(401, 'invalid_peer_session'); // verified, later inactive
    return { active: true };
  }, error => error instanceof PeerSessionError && error.status === 401);
  for (let index = 0; index < 2; index++) {
    const result = await status('junk-' + index, 'peer-a');
    assert.equal(result.ok, false);
    assert(!result.ok && 'error' in result && result.error instanceof PeerSessionError);
  }
  for (let index = 0; index < 10; index++) assert.deepEqual(await status('junk', 'peer-a'), { ok: false, rejection: tooMany(60) });
  assert.deepEqual(await status('good', 'peer-b'), { ok: false, rejection: tooMany(60) }, 'Client mismatch is an invalid receipt');
  // Valid receipts from the drained shared socket still work, up to their own person+client allowance.
  assert.deepEqual(await status('good', 'peer-a'), { ok: true, value: { active: true } });
  assert.deepEqual(await status('good', 'peer-a'), { ok: true, value: { active: true } });
  assert.deepEqual(await status('good', 'peer-a'), { ok: false, rejection: tooMany(60) });
  assert.equal(policyWork, 2, 'A denied verified receipt stops before policy and transaction work');
  // Another person, or the same person at another peer, is not starved.
  assert.deepEqual(await status('elsewhere', 'peer-b'), { ok: true, value: { active: true } });
  // A verified receipt that later fails is returned for ordinary mapping, not re-charged to the socket.
  const later = await status('other', 'peer-a');
  assert(!later.ok && 'error' in later && later.error instanceof PeerSessionError);
  // Server-side failures are neither charged nor converted to 429.
  const outage = await attemptCapability(f.budgets, PROXY, async () => { throw new Error('db down'); },
    error => error instanceof PeerSessionError && error.status === 401);
  assert(!outage.ok && 'error' in outage && outage.error instanceof Error);
});

test('real receipt store admits a verified receipt before policy work and never for unknown receipts',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const { pool, close } = await openIsolatedDatabase();
    const issuer = `https://issuer.example/${randomUUID()}`, person = randomUUID();
    const actor = { issuer, subject: randomUUID(), sid: randomUUID(), client: 'wp-site-a', expiresAt: Math.floor(Date.now() / 1000) + 300 };
    let policyCalls = 0;
    const peers = new PeerSessions(pool, issuer, async client => { policyCalls++; return client === 'wp-site-a'; });
    const f = budgets({ capability: { capacity: 2, refillPerMinute: 1 } });
    const invalid = (error: unknown) => error instanceof PeerSessionError && error.status === 401;
    try {
      await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
      await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.subject, person]);
      const { receipt } = await peers.issue(actor, person);
      const admitted: unknown[] = [];
      const status = (value: string, client = actor.client) => attemptCapability(f.budgets, PROXY, admit =>
        peers.status(value, client, subject => { admitted.push(subject); admit(subject); }), invalid);
      for (let index = 0; index < 2; index++) assert(!(await status('x'.repeat(43))).ok);
      assert.deepEqual(await status('y'.repeat(43)), { ok: false, rejection: tooMany(60) });
      assert.deepEqual(await status(receipt, 'wp-site-b'), { ok: false, rejection: tooMany(60) });
      assert.deepEqual(admitted, [], 'Unknown or wrong-client receipts are never admitted as verified');
      policyCalls = 0;
      for (let index = 0; index < 2; index++) {
        const result = await status(receipt);
        assert(result.ok && (result.value as { active: boolean }).active === true);
      }
      assert.deepEqual(admitted, [{ personId: person, clientId: actor.client }, { personId: person, clientId: actor.client }]);
      assert.deepEqual(await status(receipt), { ok: false, rejection: tooMany(60) });
      assert.equal(policyCalls, 2, 'The denied verified request did no client-policy work');
      const ending = await attemptCapability(f.budgets, OTHER_SOCKET, admit => peers.end(receipt, actor.client, admit), invalid);
      assert.deepEqual(ending, { ok: false, rejection: tooMany(60) }, 'The person+client allowance follows the receipt, not the socket');
      f.at(60_000);
      const ended = await attemptCapability(f.budgets, OTHER_SOCKET, admit => peers.end(receipt, actor.client, admit), invalid);
      assert(ended.ok && (ended.value as { ended: boolean }).ended === true);
    } finally { await close(); }
  });
