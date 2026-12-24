import assert from 'node:assert/strict';
import test from 'node:test';
import { accountVerificationContract as contract, identityCheckText, parseAccountVerification } from '../lib/account-verification';

const decidedAt = '2026-12-24T10:00:00.000Z';

test('a result is shown only when it is complete and known', () => {
  assert.deepEqual(parseAccountVerification({ contract, identity: null }), { state: 'none' });
  for (const outcome of ['pending', 'verified', 'rejected']) {
    assert.deepEqual(parseAccountVerification({ contract, identity: { outcome, decidedAt } }), { state: 'result', check: { outcome, decidedAt } });
  }
  for (const bad of [null, [], {}, { contract }, { contract: 'other', identity: null }, { contract, identity: {} }, { contract, identity: { outcome: 'withdrawn', decidedAt } },
    { contract, identity: { outcome: 'verified' } }, { contract, identity: { outcome: 'verified', decidedAt: 'today' } }]) {
    assert.deepEqual(parseAccountVerification(bad), { state: 'unavailable' }, JSON.stringify(bad));
  }
});

test('only a verified result says that the identity was confirmed', () => {
  assert.deepEqual(Object.entries(identityCheckText).filter(([, text]) => /\bconfirmed\b/.test(text)).map(([outcome]) => outcome), ['verified']);
});
