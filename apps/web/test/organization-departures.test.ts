import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { departureQuery, departuresPath, loadDepartures, parseDepartures } from '../lib/organization-departures';

const org = '11111111-1111-4111-8111-111111111111', ama = '33333333-3333-4333-8333-333333333333';
const app = (extra = {}) => ({ applicationId: org, name: 'Stock app', entryEnded: true, accessEnded: false, state: 'closed', proof: 'app_told', at: '2026-12-25T10:00:00.000Z', ...extra });
const answer = (apps: object[] = [app()]) => ({ contract: 'accesslobby.organization-departures.v0.1', organizationId: org,
  departures: [{ id: ama, personId: ama, reason: 'removed', endedAt: '2026-12-25T10:00:00.000Z', memberAgain: false, apps }] });

test('LEAVE-001: only a complete answer about this organization is shown', () => {
  assert.equal(parseDepartures(answer(), org)?.[0]?.apps[0]?.state, 'closed');
  for (const value of [null, answer([app({ state: 'done' })]), answer([app({ proof: 'trust_me' })]), answer([app({ at: 'soon' })]), { ...answer(), organizationId: ama }]) {
    assert.equal(parseDepartures(value, org), null);
  }
});

test('LEAVE-001: the page address is checked, and sign-in comes back to the page', async () => {
  assert.equal(departuresPath(org, { person: ama, notice: 'removed' }), `/organizations/${org}/leavers?person=${ama}&notice=removed`);
  assert.deepEqual(departureQuery({ person: ama.toUpperCase() }), { person: ama });
  for (const value of [{ person: 'x' }, { person: [ama, ama] }, { notice: 'other' }, { extra: '1' }]) assert.equal(departureQuery(value), null);
  assert.equal(accountLoginReturn(departuresPath(org)), `/organizations/${org}/leavers`);
  assert.equal(accountLoginReturn(`/apps/manage/${org}/leavers`), null);
  assert.equal(accountLoginDestination(departuresPath(org)), 'the people who left the organization');
  const status = async (code: number) => (await loadDepartures(org, undefined, async () => new Response('{}', { status: code }))).state;
  assert.deepEqual([await status(401), await status(403), await status(500), await status(200)], ['signed-out', 'not-allowed', 'unavailable', 'unavailable']);
});
