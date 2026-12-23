import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationConnectionContract, connectionControls, connectionCopy, parseApplicationConnection, refusalAdvice } from '../lib/application-connection';

const id = '11111111-1111-4111-8111-111111111111', at = '2026-12-22T10:00:00.000Z';
const states = { active: 'working', domain: 'working', identity: 'working', entry: 'working', receipt: 'working', session_check: 'working', sign_out: 'not_seen', sign_out_notice: 'not_registered' };
const payload = (change = {}) => ({ contract: applicationConnectionContract, application: { id, clientId: 'example', name: 'Example app' }, checkedAt: at, recordedSince: at,
  checks: Object.entries({ ...states, ...change }).map(([check, state]) => ({ id: check, state, lastAcceptedAt: null as string | null, lastRefusal: null as unknown })) });

test('a connection answer for another app, a missing check or an odd refusal is not shown', () => {
  assert.equal(parseApplicationConnection(payload(), id)?.checks.entry.state, 'working');
  const refused = payload(); refused.checks[3]!.lastRefusal = { at, code: 'application_entry_denied' };
  assert.equal(parseApplicationConnection(refused, id)?.checks.entry.lastRefusal?.code, 'application_entry_denied');
  const odd = payload(); odd.checks[3]!.lastRefusal = { at, code: '<b>' };
  const short = payload(); short.checks.pop();
  for (const bad of [null, odd, short, payload({ entry: 'fine' }), { ...payload(), checkedAt: 'now' }]) assert.equal(parseApplicationConnection(bad, id), null);
  assert.equal(parseApplicationConnection(payload(), id.replaceAll('1', '2')), null);
});

test('every state a check can reach has words, and a refusal is explained only when the guide explains it', () => {
  const reachable = { active: ['working', 'attention'], domain: ['working', 'not_seen'], identity: ['working', 'not_seen'], entry: ['working', 'attention', 'not_seen'],
    receipt: ['working', 'attention', 'not_seen'], session_check: ['working', 'attention', 'not_seen'], sign_out: ['working', 'not_seen'], sign_out_notice: ['registered', 'not_registered'] };
  for (const [check, expected] of Object.entries(reachable)) assert.deepEqual(Object.keys(connectionCopy[check as keyof typeof connectionCopy].text).sort(), [...expected].sort());
  assert.match(refusalAdvice('application_entry_denied')!, /entry grant/);
  assert.equal(refusalAdvice('toString'), null);
});

test('control over an app is claimed only where the app is seen to ask', () => {
  const answers = (change = {}) => connectionControls(parseApplicationConnection(payload(change), id)!).map(item => item.answer);
  assert.deepEqual(answers(), ['Yes', 'Yes', 'Yes, within 30 seconds of use', 'No', 'No']);
  assert.deepEqual(answers({ entry: 'attention', session_check: 'not_seen' }), ['Yes', 'Not confirmed', 'Not confirmed', 'No', 'No']);
});
