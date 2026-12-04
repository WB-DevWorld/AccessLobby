import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { notesFixture } from './notes-fixture.mjs';

for (const [expectedStage, options] of [
  ['discovery', { callbackFailure: 'discovery' }],
  ['token_exchange', { callbackFailure: 'token_exchange' }],
  ['id_token_validation', { idSeconds: -10 }],
  ['access_token_validation', { accessSid: 'different' }],
  ['identity_resolution', { callbackFailure: 'identity_resolution' }],
  ['receipt_validation', { receiptVariant: 'malformed' }],
]) {
  test(`real callback failure reports only its bounded ${expectedStage} stage and correlation`, async () => {
    const f = await notesFixture(options);
    try {
      const response = await f.callback('alice');
      assert.equal(response.status, 502);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('location'), null);
      for (let attempt = 0; attempt < 20 && !f.failureRecords.length; attempt++) await delay(10);
      assert.equal(f.failureRecords.length, 1);
      const [record] = f.failureRecords;
      assert.deepEqual(Object.keys(record).sort(), ['callbackStage', 'event', 'kind', 'requestId']);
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
