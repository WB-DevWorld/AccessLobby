import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountResolutionError, resolveAccountLanding, resolveAccountSession } from '../lib/account-landing';

const personId = 'b81b1db0-98b3-4e61-9922-e1bedfefba11';
const orgId = 'a5421903-4e88-4be0-8ca7-605d26578741';
const identity = { contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' } };
const personal = { person: { id: personId }, contexts: [{ type: 'personal' }], invitations: [] };

function service(me: unknown = identity, contexts: unknown = personal, status = 200) {
  const called: string[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    assert.equal(init.headers && (init.headers as Record<string, string>).authorization, 'Bearer token');
    called.push(url);
    return Response.json(url.endsWith('/v1/me') ? me : contexts,
      { status: url.endsWith('/v1/me') ? status : 200 });
  }) as typeof fetch;
  return { called, fetcher };
}

test('post-authentication resolves the person and routes by live account relationships', async () => {
  const only = service();
  assert.equal(await resolveAccountLanding('token', 'http://api', only.fetcher), '/account');
  assert.deepEqual(only.called, ['http://api/v1/me', 'http://api/v1/contexts']);

  const org = service(identity, { ...personal, contexts: [...personal.contexts,
    { type: 'organization', id: orgId, name: 'Example cooperative', role: 'member' }] });
  assert.equal(await resolveAccountLanding('token', 'http://api', org.fetcher), '/contexts');

  const invite = service(identity, { ...personal, invitations: [{ id: orgId, organizationId: orgId,
    organizationName: 'Example cooperative', role: 'administrator', expiresAt: '2026-10-01T00:00:00Z' }] });
  assert.equal(await resolveAccountLanding('token', 'http://api', invite.fetcher), '/contexts');
});

test('post-authentication refuses a restricted, mismatched, or unavailable identity/context', async () => {
  const forbidden = service(identity, personal, 403);
  await assert.rejects(resolveAccountLanding('token', 'http://api', forbidden.fetcher),
    (error: unknown) => error instanceof AccountResolutionError && error.code === 'account_restricted');
  assert.deepEqual(forbidden.called, ['http://api/v1/me']);

  const mismatched = service(identity, { ...personal, person: { id: orgId } });
  await assert.rejects(resolveAccountLanding('token', 'http://api', mismatched.fetcher),
    (error: unknown) => error instanceof AccountResolutionError && error.code === 'account_unavailable');

  const malformed = service(identity, { ...personal, contexts: [{ type: 'personal' },
    { type: 'organization', id: orgId, name: 'Example', role: 'superadmin' }] });
  await assert.rejects(resolveAccountLanding('token', 'http://api', malformed.fetcher), AccountResolutionError);

  const suspended = service({ ...identity, person: { id: personId, status: 'suspended' } });
  await assert.rejects(resolveAccountLanding('token', 'http://api', suspended.fetcher), AccountResolutionError);
  assert.deepEqual(suspended.called, ['http://api/v1/me']);

  const offline = (async () => { throw new Error('network offline'); }) as typeof fetch;
  await assert.rejects(resolveAccountLanding('token', 'http://api', offline), AccountResolutionError);
});

test('a sign-in AccessLobby already ended is told apart from an outage', async () => {
  const resolve = (body: unknown) => resolveAccountLanding('token', 'http://api', service(body, personal, 401).fetcher);
  await assert.rejects(resolve({ error: 'session_ended' }),
    (error: unknown) => error instanceof AccountResolutionError && error.code === 'sign_in_ended');
  for (const body of [{ error: 'unauthorized' }, {}, null]) await assert.rejects(resolve(body),
    (error: unknown) => error instanceof AccountResolutionError && error.code === 'account_unavailable');
});

test('genuine callback negotiates its receipt exactly once and retains its original check baseline', async () => {
  const now = 1_800_000_000;
  const peerSession = { contract: 'accesslobby.peer-session.v0.1', receipt: 'A'.repeat(43),
    expiresAt: now + 300, checkAfterSeconds: 30, offlineGraceSeconds: 90 };
  let clock = now * 1000;
  const paths: string[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    paths.push(url);
    assert.equal((init.headers as Record<string, string>).authorization, 'Bearer token');
    if (url.endsWith('/v1/me')) {
      assert.equal((init.headers as Record<string, string>)['x-accesslobby-session-receipt'], '1');
      clock += 1000;
      return Response.json({ ...identity, peerSession });
    }
    assert.equal((init.headers as Record<string, string>)['x-accesslobby-session-receipt'], undefined);
    clock += 4000;
    return Response.json(personal);
  }) as typeof fetch;
  assert.deepEqual(await resolveAccountSession('token', now + 300, 'http://api', fetcher, () => clock),
    { destination: '/account', peerSession, receiptCheckedAt: now });
  assert.deepEqual(paths, ['http://api/v1/me', 'http://api/v1/contexts']);
});

test('callback absence supports older APIs; present malformed receipts refuse a new local session', async () => {
  const now = 1_800_000_000;
  const legacy = service();
  assert.deepEqual(await resolveAccountSession('token', now + 300, 'http://api', legacy.fetcher, () => now * 1000),
    { destination: '/account' });
  for (const peerSession of [null, {}, { contract: 'accesslobby.peer-session.v0.1', receipt: 'A'.repeat(43),
    expiresAt: now + 300, checkAfterSeconds: 30, offlineGraceSeconds: 900 }]) {
    const malformed = service({ ...identity, peerSession });
    await assert.rejects(resolveAccountSession('token', now + 300, 'http://api', malformed.fetcher, () => now * 1000), AccountResolutionError);
    assert.deepEqual(malformed.called, ['http://api/v1/me']);
  }
});
