import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { handleSharingAction } from '../lib/sharing-permission-action';
import { outsideAppsEnabled, outsideSignInUrl, parseSharingPermissions, parseSharingScreen, sharingStatus } from '../lib/sharing-permissions';

const origin = 'https://web.example.test', app = 'c81b1db0-98b3-4e61-9922-e1bedfefba12', requestId = 'd81b1db0-98b3-4e61-9922-e1bedfefba13', hash = 'a'.repeat(64);
const contract = 'accesslobby.sharing-permissions.v0.1', page = `/apps/sharing/${app}/orders`;
const screen = { contract, applicationId: app, purposeCode: 'orders', company: 'Outside Shop Ltd', app: 'Shop', requestId, language: 'en', privacyNoticeUrl: 'https://shop.example.test/privacy', wording: 'One.\nTwo.', wordingHash: hash,
  name: 'optional', email: 'needed', work: 'optional', organizations: [{ id: app, name: 'Clinic', role: 'member' }], state: 'not_asked' };
const answer = { choice: 'allowed', applicationId: app, purposeCode: 'orders', requestId, wordingHash: hash };

test('the pages stay closed unless the switch is exactly true', () => {
  for (const value of ['', 'TRUE', '1', 'true ']) assert.equal(outsideAppsEnabled(value), false);
  assert.equal(outsideAppsEnabled('true'), true);
});

test('the API answer is checked before anything is shown', () => {
  assert.equal(parseSharingScreen(screen, app, 'orders')?.company, 'Outside Shop Ltd');
  for (const bad of [{ contract: 'x' }, { applicationId: requestId }, { purposeCode: 'other' }, { wording: '' }, { privacyNoticeUrl: 'http://shop.example.test' }, { privacyNoticeUrl: 'javascript:alert(1)' }, { wordingHash: 'x' }, { state: 'fine' }, { email: 'always' }, { work: 'always' }, { organizations: [{ id: 'x', name: 'Clinic', role: 'member' }] }]) {
    assert.equal(parseSharingScreen({ ...screen, ...bad }, app, 'orders'), null, JSON.stringify(bad));
  }
  const item = { applicationId: app, app: 'Shop', company: 'Outside Shop Ltd', purposeCode: 'orders', purpose: 'Order news.', name: false, email: true, organization: null, state: 'allowed',
    decidedAt: '2026-12-22T10:00:00.000Z', askAgainAt: '2027-12-22T10:00:00.000Z',
    privacyContact: 'privacy@shop.example.test', deleteBy: null, deletedAt: null };
  assert.equal(parseSharingPermissions({ contract, truncated: false, permissions: [item] })?.permissions.length, 1);
  assert.equal(parseSharingPermissions({ contract, truncated: false, permissions: [{ ...item, state: 'fine' }] }), null);
});

test('only an allowed permission reads as sharing, and everything once allowed can be stopped', () => {
  for (const state of ['not_asked', 'refused', 'withdrawn', 'request_changed', 'confirm_again', 'app_unavailable'] as const) assert.notEqual(sharingStatus(state).label, 'Sharing');
  for (const state of ['allowed', 'request_changed', 'confirm_again', 'app_unavailable'] as const) assert.equal(sharingStatus(state).stop, true);
});

test('sign-in returns to the exact request and nowhere else', () => {
  assert.equal(accountLoginReturn(page), page);
  assert.equal(accountLoginDestination(page), 'the permission request');
  for (const bad of [`${page}/`, `${page}\n`, `/apps/sharing/${app}`, `/apps/sharing/${app}/Orders`, '/apps/sharing/action', `${page}?notice=allowed`, `${page}?continue=short`, `${page}?continue=abcdefghij&x=1`, `/apps/sharing?continue=abcdefghij`]) assert.equal(accountLoginReturn(bad), null, bad);
  assert.equal(accountLoginReturn(`${page}?continue=abcdefghij_-1`), `${page}?continue=abcdefghij_-1`);
});

test('an answer carries only what the person chose, and an unconfirmed result is never called saved', async () => {
  const sent: unknown[] = [];
  const run = (form: Record<string, string>, reply: () => Response = () => Response.json({ contract, state: form.choice, changed: true }), from = origin, session = true) =>
    handleSharingAction(new Request(`${origin}/apps/sharing/action`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form) }), origin, { hasSession: async () => session, api: async (path, init) => { sent.push([path, init.body]); return reply(); } });
  const location = async (...args: Parameters<typeof run>) => (await run(...args)).headers.get('location')?.replace(origin, '');
  assert.equal(await location({ ...answer, email: 'yes' }), '/apps/sharing?notice=allowed');
  assert.deepEqual(sent.at(-1), [`/v1/sharing-permissions/${app}/orders`, { requestId, wordingHash: hash, choice: 'allowed', name: false, email: true, organizationId: null }]);
  // The needed item sits in the same form; refusing never sends it.
  assert.equal(await location({ ...answer, choice: 'refused', email: 'yes', name: 'yes' }), '/apps/sharing?notice=refused');
  assert.deepEqual((sent.at(-1) as [string, object])[1], { requestId, wordingHash: hash, choice: 'refused', name: false, email: false, organizationId: null });
  // An organization goes only with a yes.
  await run({ ...answer, email: 'yes', organizationId: app });
  assert.equal((sent.at(-1) as [string, { organizationId: string }])[1].organizationId, app);
  await run({ ...answer, choice: 'refused', organizationId: app });
  assert.equal((sent.at(-1) as [string, { organizationId: null }])[1].organizationId, null);
  assert.equal(await location({ choice: 'withdrawn', applicationId: app, purposeCode: 'orders' }), '/apps/sharing?notice=withdrawn');
  assert.deepEqual(sent.at(-1), [`/v1/sharing-permissions/${app}/orders/withdrawal`, {}]);
  const refusal = (error: string, status: number) => () => Response.json({ error }, { status });
  assert.equal(await location(answer, refusal('sharing_request_changed', 409)), `${page}?notice=sharing_request_changed`);
  assert.equal(await location(answer, () => Response.json({ contract, state: 'refused', changed: true })), '/apps/sharing?notice=unavailable');
  assert.equal(await location(answer, () => { throw new Error('lost'); }), '/apps/sharing?notice=unavailable');
  const calls = sent.length;
  assert.equal((await run(answer, undefined, 'https://evil.example')).status, 403);
  for (const bad of [{ ...answer, choice: 'maybe' }, { ...answer, applicationId: '../x' }, { ...answer, name: 'on' }, { ...answer, organizationId: 'x' }, { ...answer, personId: app }]) assert.equal((await run(bad)).status, 400);
  assert.match((await location(answer, undefined, origin, false))!, /^\/\?notice=action_not_saved&returnTo=/);
  assert.equal(sent.length, calls);
});

test('an unfinished outside sign-in goes on only at the configured service, and only once an answer is saved', async () => {
  const number = 'abcdefghij_-123', service = 'https://connect.example.test';
  assert.equal(outsideSignInUrl(number, service), `${service}/interaction/${number}/permission`);
  for (const bad of ['short', '../../admin', `${number}/x`, 'a'.repeat(65), [number], undefined]) assert.equal(outsideSignInUrl(bad, service), null);
  for (const bad of [undefined, '', 'http://connect.example.test', `${service}/`, `${service}/path`, 'javascript:alert(1)']) assert.equal(outsideSignInUrl(number, bad ?? ''), null, bad);
  const location = async (form: Record<string, string>, reply: () => Response, session = true) =>
    (await handleSharingAction(new Request(`${origin}/apps/sharing/action`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }),
      origin, { hasSession: async () => session, api: async () => reply() })).headers.get('location')?.replace(origin, '');
  const saved = (state: string, changed = true) => () => Response.json({ contract, state, changed });
  const next = `/apps/sharing/return?continue=${number}`, form = { ...answer, continue: number };
  assert.equal(await location(form, saved('allowed')), next);
  assert.equal(await location(form, saved('allowed', false)), next);
  assert.equal(await location({ ...form, choice: 'refused' }, saved('refused')), next);
  assert.equal(await location(form, () => Response.json({ error: 'sharing_request_changed' }, { status: 409 })), `${page}?continue=${number}&notice=sharing_request_changed`);
  assert.equal(await location(form, () => { throw new Error('lost'); }), `${page}?continue=${number}&notice=unavailable`);
  assert.equal(await location(form, saved('allowed'), false), `/?${new URLSearchParams({ notice: 'action_not_saved', returnTo: `${page}?continue=${number}` })}`);
  assert.equal(await location({ ...form, continue: '../x' }, saved('allowed')), undefined);
});
