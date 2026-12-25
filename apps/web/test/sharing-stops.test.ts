import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLoginReturn } from '../lib/auth-return';
import { handleStopConfirmation } from '../lib/sharing-stop-action';
import { parseSharingStops, parseStopValue, stopValue, toDelete } from '../lib/sharing-stops';

const origin = 'https://web.example.test', organization = 'c81b1db0-98b3-4e61-9922-e1bedfefba12', app = 'd81b1db0-98b3-4e61-9922-e1bedfefba13';
const contract = 'accesslobby.sharing-stops.v0.3', path = `/organizations/${organization}/outside-apps/stopped`;
const stop = { applicationId: app, app: 'Shop', purposeCode: 'orders', version: 2, organizationAnswer: 0, stay: null, subject: `alx_${'a'.repeat(43)}`, stoppedAt: '2026-12-01T10:00:00.000Z', deleteBy: '2026-12-31T10:00:00.000Z',
  overdue: false, everything: false, name: true, email: true, work: false };
const answer = { contract, organization: { id: organization, name: 'Outside shop' }, deletionDays: 30, truncated: false, stops: [stop] };

test('stops are checked before they are shown, and name what to delete', () => {
  assert.equal(parseSharingStops(answer, organization)?.stops.length, 1);
  assert.equal(parseSharingStops(answer, app), null);
  for (const bad of [{ subject: app }, { version: 0 }, { organizationAnswer: -1 }, { stay: 'x' }, { stay: undefined }, { name: false, email: false }, { deleteBy: 'soon' }, { overdue: 'no' }]) assert.equal(parseSharingStops({ ...answer, stops: [{ ...stop, ...bad }] }, organization), null, JSON.stringify(bad));
  assert.equal(toDelete(stop), 'Name, Email address');
  assert.match(toDelete({ ...stop, everything: true }), /^Everything/);
  assert.equal(accountLoginReturn(path), path);
});

test('a company confirms exact stops only', async () => {
  const value = stopValue(stop), reference = { applicationId: app, purposeCode: 'orders', version: 2, organizationAnswer: 0, stay: null, subject: stop.subject };
  assert.equal(parseStopValue(stopValue({ ...stop, organizationAnswer: 3 }))?.organizationAnswer, 3);
  assert.deepEqual(parseStopValue(value), reference);
  assert.equal(parseStopValue(stopValue({ ...stop, stay: 'c'.repeat(32) }))?.stay, 'c'.repeat(32));
  for (const bad of ['', `${value}:x`, value.replace(':2:', ':0:'), value.replace(':0:', ':-1:'), value.replace('::', ':'), value.replace('::', ':stay:'), value.replace('alx_', 'person_')]) assert.equal(parseStopValue(bad), null, bad);
  const sent: unknown[] = [];
  const run = (body: string, reply = () => Response.json({ contract, confirmed: 1 }), from = origin, session = true) => handleStopConfirmation(new Request(`${origin}${path}/action`, { method: 'POST',
    headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body }), organization, origin, { hasSession: async () => session, api: async (url, init) => { sent.push([url, init.body]); return reply(); } });
  const notice = async (...args: Parameters<typeof run>) => (await run(...args)).headers.get('location')?.replace(`${origin}${path}?notice=`, '');
  const form = new URLSearchParams([['stop', value]]).toString();
  assert.equal(await notice(form), 'confirmed');
  assert.deepEqual(sent.at(-1), [`/v1/organizations/${organization}/sharing-stops/confirmation`, { stops: [reference] }]);
  assert.equal(await notice(form, () => Response.json({ contract, confirmed: 0 })), 'unchanged');
  assert.equal(await notice(form, () => Response.json({ error: 'sharing_stops_changed' }, { status: 409 })), 'sharing_stops_changed');
  assert.equal(await notice(form, () => { throw new Error('lost'); }), 'unavailable');
  const calls = sent.length;
  assert.equal(await notice(''), 'none_chosen');
  for (const bad of [`${form}&${form}`, `${form}&all=yes`, 'stop=x']) assert.equal((await run(bad)).status, 400, bad);
  assert.equal((await run(form, undefined, 'https://evil.example')).status, 403);
  assert.match((await run(form, undefined, origin, false)).headers.get('location')!, /notice=action_not_saved/);
  assert.equal(sent.length, calls);
  // A full page of 100 fits.
  const full = new URLSearchParams(Array.from({ length: 100 }, (_, index) => ['stop', stopValue({ ...stop, purposeCode: `a${'b'.repeat(39)}`, version: 2_000_000_000 + index, organizationAnswer: 0, stay: 'c'.repeat(32) })]));
  assert.equal(await notice(full.toString()), 'confirmed');
});
