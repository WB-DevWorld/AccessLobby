import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationInsightsContract, insightText, parseApplicationInsights } from '../lib/application-insights';

const id = '11111111-1111-4111-8111-111111111111';
const total = (value: number | null) => ({ value });
const payload = { contract: applicationInsightsContract, application: { id, name: 'Example app' }, countedAt: '2026-12-22T10:00:00.000Z',
  periodDays: 28, minimum: 5, totals: { connected: total(18), joined: total(null), joinedBefore: total(0), seen: total(13), returned: total(7) },
  directory: { listed: true, periodDays: 28, minimum: 5, since: '2026-12-24', current: { browsed: total(40), found: total(null), opened: total(0) }, previous: null } };

test('app insights keep hidden, empty and shown totals apart', () => {
  const parsed = parseApplicationInsights(payload, id)!;
  assert.deepEqual(parsed.totals, { connected: 18, joined: null, joinedBefore: 0, seen: 13, returned: 7 });
  assert.deepEqual([parsed.totals.joined, parsed.totals.joinedBefore, 1234].map(value => insightText(value, 5)), ['Fewer than 5', 'None', '1,234']);
});

test('app insights refuse another app, a small number in the clear and malformed totals', () => {
  assert.equal(parseApplicationInsights(payload, '22222222-2222-4222-8222-222222222222'), null);
  for (const bad of [null, { ...payload, contract: 'x' }, { ...payload, minimum: 1 }, { ...payload, countedAt: 'today' },
    { ...payload, totals: { ...payload.totals, seen: total(3) } }, { ...payload, totals: { ...payload.totals, seen: total(-1) } },
    { ...payload, totals: { connected: total(18) } }, { ...payload, directory: undefined }, { ...payload, directory: { ...payload.directory, listed: 'yes' } }]) assert.equal(parseApplicationInsights(bad, id), null);
});
