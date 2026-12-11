import assert from 'node:assert/strict';
import test from 'node:test';
import { errors } from 'jose';
import { SignInFailure, apiRefusal, classifyApiRefusal, classifyCallbackError, failurePage, outcomeStatus, tokenRefusal } from '../sign-in-failures.mjs';
import { setBounded, sweepExpired } from '../bounded-maps.mjs';
import { consumerOrigin, discoveryCacheSeconds, optionalLink } from '../config.mjs';

const reply = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

test('every exact API refusal the API returns maps to one outcome and status', () => {
  for (const [status, code, outcome, reason] of [
    [403, 'application_entry_denied', 'access_denied', 'application_entry_denied'],
    [403, 'application_unavailable', 'access_denied', 'application_unavailable'],
    [403, 'identity_suspended', 'access_denied', 'identity_suspended'],
    [401, 'invalid_peer_session', 'access_denied', 'receipt_refused'],
    [401, 'unauthorized', 'access_denied', 'api_token_rejected'],
    [401, 'session_ended', 'session_ended', 'session_ended'],
    [401, 'missing_session', 'session_ended', 'missing_session'],
    [429, 'session_receipt_limit', 'rate_limited', 'session_receipt_limit'],
    [429, 'request_budget_exceeded', 'rate_limited', 'request_budget_exceeded'],
    [400, 'session_receipt_unavailable', 'configuration', 'session_receipt_unavailable'],
    [503, 'identity_unavailable', 'unavailable', 'upstream_unavailable'],
  ]) {
    const failure = classifyApiRefusal(status, code);
    assert.deepEqual([failure.outcome, failure.reason, failure.status], [outcome, reason, outcomeStatus[outcome]], `${status} ${code}`);
    assert.equal(failure.upstreamError, code);
  }
  // A known code with another status is not a recognised refusal.
  assert.equal(classifyApiRefusal(500, 'application_entry_denied').outcome, 'unavailable');
  assert.equal(classifyApiRefusal(403, 'session_ended').outcome, 'configuration');
  assert.equal(classifyApiRefusal(403, undefined).reason, 'api_unexpected_refusal');
  assert.equal(classifyApiRefusal(429, 'other').outcome, 'rate_limited');
  assert.equal(classifyApiRefusal(404, 'not_found').upstreamError, undefined, 'Unknown codes are never logged');
});

test('API and token replies are read with bounded, sanitised codes and Retry-After', async () => {
  const limited = await apiRefusal(reply(429, { error: 'session_receipt_limit' }, { 'retry-after': '30' }));
  assert.equal(limited.retryAfter, 30);
  assert.equal((await apiRefusal(reply(429, { error: 'request_budget_exceeded' }, { 'retry-after': '99999' }))).retryAfter, undefined);
  assert.equal((await apiRefusal(reply(403, 'not json'))).reason, 'api_unexpected_refusal');
  assert.equal((await apiRefusal(reply(403, { error: 'x'.repeat(5000) }))).upstreamError, undefined);
  assert.equal((await tokenRefusal(reply(400, { error: 'invalid_grant' }))).outcome, 'invalid_callback');
  assert.equal((await tokenRefusal(reply(401, { error: 'invalid_client' }))).outcome, 'configuration');
  assert.equal((await tokenRefusal(reply(400, { error: 'unauthorized_client' }))).reason, 'token_client_rejected');
  assert.equal((await tokenRefusal(reply(502, {}))).outcome, 'unavailable');
  assert.equal((await tokenRefusal(reply(429, {}))).outcome, 'unavailable');
});

test('thrown errors classify by stage: local token rejection is 400, key fetch failure is an outage', () => {
  assert.equal(classifyCallbackError(new errors.JWTExpired('expired', {}), 'id_token_validation').reason, 'id_token_rejected');
  assert.equal(classifyCallbackError(new errors.JWSSignatureVerificationFailed(), 'access_token_validation').reason, 'access_token_rejected');
  assert.equal(classifyCallbackError(new errors.JWKSNoMatchingKey(), 'id_token_validation').status, 400);
  assert.equal(classifyCallbackError(new errors.JWKSTimeout(), 'id_token_validation').reason, 'upstream_timeout');
  assert.equal(classifyCallbackError(new errors.JOSEError('Expected 200 OK'), 'id_token_validation').outcome, 'unavailable');
  assert.equal(classifyCallbackError(new TypeError('fetch failed'), 'token_exchange').reason, 'upstream_unavailable');
  assert.equal(classifyCallbackError(Object.assign(new Error('t'), { name: 'TimeoutError' }), 'identity_resolution').reason, 'upstream_timeout');
  assert.equal(classifyCallbackError(new SyntaxError('json'), 'token_exchange').reason, 'upstream_invalid_response');
  const known = new SignInFailure('access_denied', 'application_entry_denied');
  assert.equal(classifyCallbackError(known, 'identity_resolution'), known);
  assert.equal(new SignInFailure('access_denied', 'invented reason').reason, 'upstream_invalid_response', 'Reasons come from a fixed list');
  assert.throws(() => new SignInFailure('invented', 'receipt_refused'), TypeError);
});

test('refusal pages are fixed text with an escaped reference and optional apps link', () => {
  const page = failurePage(new SignInFailure('access_denied', 'application_entry_denied'), { requestId: '<id>', appsUrl: 'https://a.test/apps?x="1"' });
  assert.equal(page.title, 'You don\'t have access to this app yet');
  assert.match(page.content, /Ask the app owner/);
  assert.match(page.content, /&lt;id&gt;/);
  assert.match(page.content, /href="https:\/\/a.test\/apps\?x=&quot;1&quot;"/);
  assert.doesNotMatch(failurePage(new SignInFailure('access_denied', 'receipt_refused')).content, /apps you can use/);
  assert.match(failurePage(new SignInFailure('unavailable', 'upstream_unavailable')).title, /temporarily unavailable/);
  for (const outcome of Object.keys(outcomeStatus)) {
    const reason = { access_denied: 'receipt_refused', session_ended: 'session_ended', rate_limited: 'api_rate_limited',
      invalid_callback: 'id_token_rejected', configuration: 'issuer_metadata_mismatch', entry_unavailable: 'entry_check_unavailable',
      unavailable: 'upstream_unavailable' }[outcome];
    const text = JSON.stringify(failurePage(new SignInFailure(outcome, reason)));
    if (outcome !== 'unavailable') assert.doesNotMatch(text, /temporarily unavailable/, outcome);
  }
});

test('bounded maps evict the oldest entry at their cap and sweep expired entries', () => {
  const map = new Map();
  for (let i = 0; i < 5; i++) setBounded(map, `k${i}`, { expires: i }, 3);
  assert.deepEqual([...map.keys()], ['k2', 'k3', 'k4']);
  setBounded(map, 'k3', { expires: 9 }, 3);
  assert.deepEqual([...map.keys()], ['k2', 'k4', 'k3']);
  assert.equal(sweepExpired(map, value => value.expires <= 4, 4), 2);
  assert.deepEqual([...map.keys()], ['k3']);
});

test('consumer origin is normalised and other configuration is validated', () => {
  assert.equal(consumerOrigin('https://app.example.test/'), 'https://app.example.test');
  assert.equal(consumerOrigin('https://APP.example.test'), 'https://app.example.test');
  assert.equal(consumerOrigin('http://127.0.0.1:4000/'), 'http://127.0.0.1:4000');
  for (const value of ['https://app.example.test/path', 'https://app.example.test/?x=1', 'https://app.example.test/#x',
    'https://user@app.example.test', 'not a url', 'https://app.example.test/?']) {
    assert.throws(() => consumerOrigin(value), /CONSUMER_ORIGIN must be an origin/, value);
  }
  assert.throws(() => consumerOrigin('http://app.example.test'), /HTTPS required/);
  assert.equal(optionalLink('', 'X'), undefined);
  assert.equal(optionalLink('https://accesslobby.example.test/apps', 'X'), 'https://accesslobby.example.test/apps');
  assert.throws(() => optionalLink('javascript:alert(1)', 'X'));
  assert.throws(() => optionalLink('http://accesslobby.example.test/apps', 'X'));
  assert.equal(discoveryCacheSeconds(undefined), 300);
  assert.equal(discoveryCacheSeconds('0'), 0);
  assert.throws(() => discoveryCacheSeconds('-1'));
  assert.throws(() => discoveryCacheSeconds('5000'));
});
