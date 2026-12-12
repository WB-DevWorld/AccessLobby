import assert from 'node:assert/strict';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

// The callback classifies each failure by cause. Refusals are never shown as an
// outage, and no refusal creates an account-choice handle or a local session.
const get = (f, path) => fetch(`${f.origin}${path}`, { redirect: 'manual' });
async function assertNothingStored(f, response) {
  assert.equal(response.headers.get('set-cookie'), null, 'No session, pending-account or flow cookie');
  assert.equal(response.headers.get('location'), null);
  assert.equal((await get(f, '/account-choice')).status, 401, 'No pending local account');
  assert.equal((await get(f, '/private')).status, 401, 'No local session');
}
async function refused(f, expected) {
  const before = f.failureRecords.length;
  const response = await f.callback('alice');
  const body = await response.text();
  assert.equal(response.status, expected.status, `${expected.reason}: HTTP status`);
  assert.match(body, expected.page, `${expected.reason}: page`);
  if (expected.status !== 502) assert.doesNotMatch(body, /temporarily unavailable/);
  await assertNothingStored(f, response);
  const record = (await f.waitForFailureRecords(before + 1)).at(-1);
  assert.equal(record.event, 'consumer.failure');
  assert.equal(record.outcome, expected.outcome);
  assert.equal(record.reason, expected.reason);
  assert.equal(record.status, expected.status);
  assert.equal(record.requestId, response.headers.get('x-request-id'));
  assert.ok(body.includes(record.requestId), 'The page shows the reference an operator can search for');
  f.assertPrivate(body, JSON.stringify(record));
  return { response, body, record };
}
const accessPage = /You don&#39;t have access to this app yet/;

test('staging case: no entry grant and APP_ENTRY_REQUIRED=false gives a 403 access page, not 502', async () => {
  const f = await notesFixture({ notesEnabled: false, entryRequired: false, receiptVariant: 'valid', enforceReceiptAdmission: true,
    appsUrl: 'https://accesslobby.example.test/apps' });
  try {
    f.setEntry('ungranted');
    const { response, body, record } = await refused(f, { status: 403, page: accessPage, outcome: 'access_denied', reason: 'application_entry_denied' });
    assert.equal(record.callbackStage, 'identity_resolution');
    assert.equal(record.upstreamError, 'application_entry_denied');
    assert.match(body, /Your access to this app has not been granted or has ended/);
    assert.match(body, /Ask the app owner to give your AccessLobby account access/);
    assert.match(body, /href="https:\/\/accesslobby.example.test\/apps"/);
    assert.equal(f.negotiations, 1);
    assert.equal(f.receiptlessRequests, 0, 'A refused receipt never retries identity without one');
    assert.equal(f.entryChecks, 1, 'One diagnostic entry read names the cause');
    const requestId = response.headers.get('x-request-id');
    assert.deepEqual(f.apiRequestIds, [requestId, requestId], 'API calls carry the consumer request ID for log correlation');
    f.setEntry('allowed');
    const admitted = await f.callback('alice');
    assert.equal(admitted.status, 303);
    assert.equal(admitted.headers.get('location'), '/account-choice', 'The refusal created no local account');
  } finally { await f.close(); }
});

test('a refused receipt is named precisely by the diagnostic entry read', async () => {
  const f = await notesFixture({ notesEnabled: false, entryRequired: false, receiptVariant: 'valid', enforceReceiptAdmission: true });
  try {
    for (const [entry, expected] of [
      ['application_unavailable', { status: 403, page: /not currently accepting AccessLobby sign-ins/, outcome: 'access_denied', reason: 'application_unavailable' }],
      ['identity_suspended', { status: 403, page: /Your AccessLobby account is not active/, outcome: 'access_denied', reason: 'identity_suspended' }],
      ['session_ended', { status: 401, page: /Sign-in session ended/, outcome: 'session_ended', reason: 'session_ended' }],
      ['unavailable', { status: 403, page: accessPage, outcome: 'access_denied', reason: 'receipt_refused' }],
    ]) {
      f.setEntry(entry);
      await refused(f, expected);
    }
  } finally { await f.close(); }
});

test('each exact /v1/me refusal maps to its own class', async () => {
  const f = await notesFixture({ notesEnabled: false, entryRequired: false, receiptVariant: 'valid' });
  try {
    for (const [reply, expected] of [
      [{ status: 401, error: 'invalid_peer_session' }, { status: 403, page: accessPage, outcome: 'access_denied', reason: 'receipt_refused' }],
      [{ status: 403, error: 'identity_suspended' }, { status: 403, page: /Your AccessLobby account is not active/, outcome: 'access_denied', reason: 'identity_suspended' }],
      [{ status: 401, error: 'unauthorized' }, { status: 403, page: /not currently accepting/, outcome: 'access_denied', reason: 'api_token_rejected' }],
      [{ status: 401, error: 'session_ended' }, { status: 401, page: /Sign-in session ended/, outcome: 'session_ended', reason: 'session_ended' }],
      [{ status: 429, error: 'request_budget_exceeded' }, { status: 429, page: /too many requests/, outcome: 'rate_limited', reason: 'request_budget_exceeded' }],
      [{ status: 400, error: 'session_receipt_unavailable' }, { status: 500, page: /sign-in setup needs attention/, outcome: 'configuration', reason: 'session_receipt_unavailable' }],
      [{ status: 404, error: 'not_found' }, { status: 500, page: /sign-in setup needs attention/, outcome: 'configuration', reason: 'api_unexpected_refusal' }],
      [{ status: 503, error: 'identity_unavailable' }, { status: 502, page: /temporarily unavailable/, outcome: 'unavailable', reason: 'upstream_unavailable' }],
      [{ status: 500, error: 'internal' }, { status: 502, page: /temporarily unavailable/, outcome: 'unavailable', reason: 'upstream_unavailable' }],
      ['reset', { status: 502, page: /temporarily unavailable/, outcome: 'unavailable', reason: 'upstream_unavailable' }],
    ]) {
      f.setIdentityReply(reply);
      const checks = f.entryChecks;
      const { record } = await refused(f, expected);
      assert.equal(f.entryChecks - checks, reply.error === 'invalid_peer_session' ? 1 : 0, 'Only a refused receipt triggers the diagnostic entry read');
      if (reply.error && reply.error !== 'not_found' && reply.error !== 'internal') assert.equal(record.upstreamError, reply.error);
      else assert.equal(Object.hasOwn(record, 'upstreamError'), false, 'Unknown upstream codes are never logged');
    }
    f.setIdentityReply({ status: 429, error: 'session_receipt_limit', retryAfter: 30 });
    const { response } = await refused(f, { status: 429, page: /Close other tabs/, outcome: 'rate_limited', reason: 'session_receipt_limit' });
    assert.equal(response.headers.get('retry-after'), '30');
    f.setIdentityReply(undefined);
    assert.equal((await f.callback('alice')).status, 303);
    assert.equal(f.receiptlessRequests, 0);
  } finally { await f.close(); }
});

test('an identity request that times out is an outage', async () => {
  const f = await notesFixture({ notesEnabled: false, entryRequired: false, receiptVariant: 'valid' });
  try {
    f.setIdentityReply('slow');
    await refused(f, { status: 502, page: /temporarily unavailable/, outcome: 'unavailable', reason: 'upstream_timeout' });
  } finally { await f.close(); }
});

test('required entry preflight refusals keep their exact class before any receipt', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', enforceReceiptAdmission: true });
  try {
    for (const [entry, expected] of [
      ['revoked', { status: 403, page: accessPage, outcome: 'access_denied', reason: 'application_entry_denied' }],
      ['application_unavailable', { status: 403, page: /not currently accepting/, outcome: 'access_denied', reason: 'application_unavailable' }],
      ['session_ended', { status: 401, page: /Sign-in session ended/, outcome: 'session_ended', reason: 'session_ended' }],
      ['unavailable', { status: 503, page: /App entry check unavailable/, outcome: 'entry_unavailable', reason: 'entry_check_unavailable' }],
    ]) {
      f.setEntry(entry);
      const { record } = await refused(f, expected);
      assert.equal(record.callbackStage, 'entry_preflight');
    }
    assert.equal(f.identityRequests, 0);
  } finally { await f.close(); }
});

test('token endpoint refusals are a bad callback or app setup, not an outage', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid' });
  try {
    f.setTokenReply({ status: 400, error: 'invalid_grant' });
    const grant = await refused(f, { status: 400, page: /We could not complete sign-in/, outcome: 'invalid_callback', reason: 'token_exchange_rejected' });
    assert.equal(grant.record.upstreamError, 'invalid_grant');
    f.setTokenReply({ status: 401, error: 'invalid_client' });
    await refused(f, { status: 500, page: /sign-in setup needs attention/, outcome: 'configuration', reason: 'token_client_rejected' });
    f.setTokenReply({ status: 503, error: 'temporarily_unavailable' });
    await refused(f, { status: 502, page: /temporarily unavailable/, outcome: 'unavailable', reason: 'upstream_unavailable' });
    assert.equal(f.identityRequests, 0);
  } finally { await f.close(); }
});

test('an issuer error or bad state on the callback is a logged 400 with only a known error code', async () => {
  const f = await notesFixture({ notesEnabled: false });
  try {
    const pending = await f.beginCallback('alice');
    const url = new URL(pending.url); url.searchParams.set('error', 'access_denied');
    const response = await fetch(url, { redirect: 'manual', headers: { cookie: pending.cookie } });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /We could not complete sign-in/);
    const [record] = await f.waitForFailureRecords(1);
    assert.equal(record.reason, 'authorization_error');
    assert.equal(record.upstreamError, 'access_denied');
    const injected = await fetch(`${f.origin}/callback?state=x&code=y&error=%7B%22evil%22%7D`, { redirect: 'manual' });
    assert.equal(injected.status, 400);
    const [, second] = await f.waitForFailureRecords(2);
    assert.equal(Object.hasOwn(second, 'upstreamError'), false);
  } finally { await f.close(); }
});

test('issuer metadata and keys are reused across sign-ins; a trailing slash on CONSUMER_ORIGIN is normalised', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', originSuffix: '/' });
  try {
    for (const user of ['alice', 'bob', 'alice']) assert.equal((await f.callback(user)).status, 303);
    assert.equal(f.discoveryRequests, 1);
    assert.equal(f.jwksRequests, 1);
    const login = await fetch(`${f.origin}/login`, { redirect: 'manual' });
    assert.equal(new URL(login.headers.get('location')).searchParams.get('redirect_uri'), `${f.origin}/callback`);
  } finally { await f.close(); }
});
