import assert from 'node:assert/strict';
import { test } from 'node:test';
import { operatorQueues, operatorWaitingContract, parseOperatorWaiting } from '../lib/operator-waiting';

const empty = Object.keys(operatorQueues).map(queue => ({ queue, count: 0, since: null as string | null, lapsesAt: null as string | null }));
const since = '2026-12-01T00:00:00.000Z', lapsesAt = '2026-12-31T00:00:00.000Z';
const answer = (queues: object[]) => ({ contract: operatorWaitingContract, queues });

test('only queues with something in them are shown, recovery first', () => {
  assert.deepEqual(parseOperatorWaiting(answer(empty)), []);
  const some = empty.map(item => ['reports', 'recovery'].includes(item.queue) ? { ...item, count: 2, since, lapsesAt: item.queue === 'recovery' ? lapsesAt : null } : item);
  assert.deepEqual(parseOperatorWaiting(answer(some.reverse())), [{ queue: 'recovery', count: 2, since, lapsesAt }, { queue: 'reports', count: 2, since, lapsesAt: null }]);
});

test('an incomplete or malformed answer never reads as nothing waiting', () => {
  for (const bad of [null, {}, { contract: 'other', queues: empty }, answer([]), answer(empty.slice(1)), answer([...empty, empty[0]!]),
    answer([{ ...empty[0], count: 1 }, ...empty.slice(1)]), answer([{ ...empty[0], count: -1 }, ...empty.slice(1)]),
    answer([{ ...empty[0], queue: 'toString' }, ...empty.slice(1)]), answer([{ ...empty[0], lapsesAt: 'soon' }, ...empty.slice(1)])]) assert.equal(parseOperatorWaiting(bad), null);
});
