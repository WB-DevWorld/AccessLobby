import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordServerError, serverErrorState } from '../lib/server-errors';

test('five unhandled errors within half an hour raise attention, remembered for twelve hours', () => {
  for (let at = 0; at < 4; at++) recordServerError(at);
  assert.equal(serverErrorState(10), 'ok');
  recordServerError(5);
  assert.equal(serverErrorState(10), 'attention');
  assert.equal(serverErrorState(31 * 60_000), 'recent');
  assert.equal(serverErrorState(13 * 60 * 60_000), 'ok');
});
