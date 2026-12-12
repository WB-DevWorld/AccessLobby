import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { notesFixture } from './notes-fixture.mjs';

// Outages stay 502; tokens that fail local validation are a 400, not an outage.
for (const [expectedStage, options, expectedStatus, expectedOutcome, expectedReason] of [
  ['discovery', { callbackFailure: 'discovery', discoveryCacheSeconds: 0 }, 502, 'unavailable', 'upstream_unavailable'],
  ['token_exchange', { callbackFailure: 'token_exchange' }, 502, 'unavailable', 'upstream_unavailable'],
  ['id_token_validation', { idSeconds: -10 }, 400, 'invalid_callback', 'id_token_rejected'],
  ['access_token_validation', { accessSid: 'different' }, 400, 'invalid_callback', 'access_token_rejected'],
  ['identity_resolution', { callbackFailure: 'identity_resolution' }, 502, 'unavailable', 'upstream_unavailable'],
  ['receipt_validation', { receiptVariant: 'malformed' }, 502, 'unavailable', 'upstream_invalid_response'],
]) {
  test(`real callback failure reports only its bounded ${expectedStage} stage and correlation`, async () => {
    const f = await notesFixture(options);
    try {
      const response = await f.callback('alice');
      assert.equal(response.status, expectedStatus);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('location'), null);
      for (let attempt = 0; attempt < 20 && !f.failureRecords.length; attempt++) await delay(10);
      assert.equal(f.failureRecords.length, 1);
      const [record] = f.failureRecords;
      assert.deepEqual(Object.keys(record).sort(), ['callbackStage', 'event', 'kind', 'outcome', 'reason', 'requestId', 'status']);
      assert.equal(record.status, expectedStatus);
      assert.equal(record.outcome, expectedOutcome);
      assert.equal(record.reason, expectedReason);
      assert.equal(record.event, 'consumer.failure');
      assert.equal(record.callbackStage, expectedStage);
      assert.equal(record.requestId, response.headers.get('x-request-id'));
      assert.equal(typeof record.kind, 'string');
      f.assertPrivate(JSON.stringify(record), await response.text());
      if (expectedStage === 'discovery') {
        const loginFailure = await fetch(`${f.origin}/login`, { redirect: 'manual' });
        assert.equal(loginFailure.status, 502);
        for (let attempt = 0; attempt < 20 && f.failureRecords.length < 2; attempt++) await delay(10);
        const next = f.failureRecords[1];
        assert.deepEqual(Object.keys(next).sort(), ['event', 'kind', 'requestId'], 'Callback stage cannot leak into a different request');
        assert.equal(next.requestId, loginFailure.headers.get('x-request-id'));
        f.assertPrivate(JSON.stringify(next));
      }
    } finally { await f.close(); }
  });
}

test('successful callback emits no failure stage and still keeps credentials private', async () => {
  const f = await notesFixture();
  try {
    const response = await f.callback('alice');
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/account-choice');
    assert.deepEqual(f.failureRecords, []);
    f.assertPrivate(await response.text());
  } finally { await f.close(); }
});
