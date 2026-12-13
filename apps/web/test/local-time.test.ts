import assert from 'node:assert/strict';
import test from 'node:test';
import { formatUtc } from '../components/local-time';

test('the server fallback names UTC so a time without JavaScript is never ambiguous', () => {
  assert.equal(formatUtc('2026-12-13T01:30:00.000Z'), '13 Dec 2026, 01:30 UTC');
  assert.equal(formatUtc('2026-12-13T23:30:00.000Z', true), '13 Dec 2026, UTC');
  assert.equal(formatUtc('not a date'), 'not a date');
});
