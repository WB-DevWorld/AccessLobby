import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdminAccess } from '../lib/admin-model';
import { accountLoginReturn, operatorLoginReturn } from '../lib/auth-return';
import { handleCompanyAction, handleCompanyReview } from '../lib/company-check-action';
import { companyStatus, confirmSoon, parseCompany, parseCompanyQueue } from '../lib/company-checks';

const origin = 'https://web.example.test', organization = 'c81b1db0-98b3-4e61-9922-e1bedfefba12', id = 'd81b1db0-98b3-4e61-9922-e1bedfefba13';
const contract = 'accesslobby.company-checks.v0.1', at = '2026-12-22T10:00:00.000Z';
const check = { id, legalName: 'Outside Shop Ltd', website: 'shop.example.test', websiteProven: true, privacyNoticeUrl: 'https://shop.example.test/privacy', privacyContact: 'privacy@shop.example.test',
  submittedAt: at, status: 'requested', confirmBy: null };
const request = { id, purposeCode: 'orders', version: 1, purpose: 'Order news.', name: 'none', email: 'needed', work: 'none', status: 'requested' };
const company = { contract, organization: { id: organization, name: 'Outside shop' }, stops: { open: 0, overdue: 0 }, state: 'waiting', latest: check, approved: null, terms: { version: 't1', lines: ['One.'] },
  applications: [{ id, name: 'Shop', provenHost: null, requests: [request] }] };
const post = (path: string, form: Record<string, string>, from = origin) => new Request(origin + path, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });

test('company answers are checked before anything is shown', () => {
  assert.equal(parseCompany(company, organization)?.applications[0]?.requests.length, 1);
  assert.equal(parseCompany(company, id), null);
  for (const bad of [{ contract: 'x' }, { state: 'fine' }, { stops: { open: -1, overdue: 0 } }, { latest: { ...check, privacyNoticeUrl: 'javascript:alert(1)' } }, { terms: { version: 't1', lines: [1] } },
    { applications: [{ ...company.applications[0], requests: [{ ...request, email: 'always' }] }] }]) assert.equal(parseCompany({ ...company, ...bad }, organization), null, JSON.stringify(bad));
  const named = { id: organization, name: 'Outside shop' };
  const app = { id, name: 'Shop', version: '3', organization: named, state: 'accepted', reviewed: true, missing: ['company_check'] };
  const queue = { contract, truncated: false, apps: [app], overdue: [{ organization: named, waiting: 2, oldestDeleteBy: at }], ending: [{ organization: named, confirmBy: at }], checks: [{ ...check, organization: named }], requests: [{ ...request, application: { id, name: 'Shop' }, organization: named, neededReason: 'To send them.', companyChecked: false }] };
  assert.equal(parseCompanyQueue(queue)?.requests[0]?.companyChecked, false);
  assert.deepEqual(parseCompanyQueue(queue)?.apps, [app]);
  assert.deepEqual(parseCompanyQueue(queue)?.ending, queue.ending);
  assert.equal(parseCompanyQueue({ ...queue, checks: [check] }), null); assert.equal(parseCompanyQueue({ ...queue, ending: [{ organization: named, confirmBy: 'soon' }] }), null);
  for (const bad of [{ state: 'open' }, { missing: ['luck'] }, { version: 3 }, { organization: null }]) assert.equal(parseCompanyQueue({ ...queue, apps: [{ ...app, ...bad }] }), null, JSON.stringify(bad));
});

test('only a complete check reads as checked', () => {
  for (const state of ['not_started', 'waiting', 'not_approved', 'confirm_again', 'terms_changed', 'website_unproven'] as const) assert.notEqual(companyStatus(state).tone, 'success');
  assert.equal(companyStatus('complete').tone, 'success');
});

test('a company is reminded in the last 60 days, unless it already sent its details again', () => {
  const approved = { ...check, status: 'approved' as const, confirmBy: '2027-03-01T10:00:00.000Z' }, page = { state: 'complete' as const, latest: approved, approved };
  assert.equal(confirmSoon(page, Date.parse('2026-12-30T09:59:00.000Z')), null);
  assert.equal(confirmSoon(page, Date.parse('2026-12-31T10:00:00.000Z')), approved.confirmBy);
  assert.equal(confirmSoon({ ...page, latest: { ...check, status: 'requested' } }, Date.parse('2027-02-01T10:00:00.000Z')), null);
  assert.equal(confirmSoon({ ...page, state: 'confirm_again' }, Date.parse('2027-03-02T10:00:00.000Z')), null);
});

test('sign-in returns to both pages', () => {
  assert.equal(accountLoginReturn(`/organizations/${organization}/outside-apps`), `/organizations/${organization}/outside-apps`);
  for (const bad of [`/organizations/${organization}/outside-apps/action`, `/organizations/${organization}/outside-apps\n`]) assert.equal(accountLoginReturn(bad), null);
  assert.equal(operatorLoginReturn('/admin/outside-companies'), '/admin/outside-companies');
});

test('a company sends only its own details and requests', async () => {
  const sent: unknown[] = [], path = `/organizations/${organization}/outside-apps`;
  const run = (form: Record<string, string>, reply = () => Response.json({ contract, state: 'waiting' }), from = origin, session = true) =>
    handleCompanyAction(post(`${path}/action`, form, from), organization, origin, { hasSession: async () => session, api: async (url, init) => { sent.push([url, init.body]); return reply(); } });
  const location = async (...args: Parameters<typeof run>) => (await run(...args)).headers.get('location')?.replace(origin, '');
  const details = { legalName: 'Outside Shop Ltd', website: 'shop.example.test', privacyNoticeUrl: check.privacyNoticeUrl, privacyContact: check.privacyContact, acceptedTerms: 't1' };
  assert.equal(await location({ intent: 'check', ...details }), `${path}?notice=submitted`);
  assert.deepEqual(sent.at(-1), [`/v1/organizations/${organization}/company-checks`, details]);
  const ask = { intent: 'request', applicationId: id, purposeCode: 'orders', purpose: 'Send you  order news.', name: 'none', email: 'optional', work: 'needed', neededReason: ' ' };
  assert.equal(await location(ask, () => Response.json({ contract: 'accesslobby.sharing-permissions.v0.1' })), `${path}?notice=proposed`);
  assert.deepEqual(sent.at(-1), [`/v1/applications/${id}/sharing-requests`, { purposeCode: 'orders', purpose: 'Send you order news.', name: 'none', email: 'optional', work: 'needed', neededReason: null }]);
  assert.equal(await location({ intent: 'check', ...details }, () => Response.json({ error: 'invalid_website' }, { status: 400 })), `${path}?notice=invalid_website`);
  assert.equal(await location({ intent: 'check', ...details }, () => { throw new Error('lost'); }), `${path}?notice=unavailable`);
  assert.equal(await location({ intent: 'check', ...details }, () => new Response('<html>')), `${path}?notice=unavailable`);
  const calls = sent.length;
  assert.equal((await run({ intent: 'check', ...details }, undefined, 'https://evil.example')).status, 403);
  for (const bad of [{ intent: 'other' }, { intent: 'check', ...details, organizationId: id }, { ...ask, applicationId: '../x' }]) assert.equal((await run(bad)).status, 400);
  assert.match((await location({ intent: 'check', ...details }, undefined, origin, false))!, /^\/\?notice=action_not_saved/);
  assert.equal(sent.length, calls);
});

test('only a reviewer decides, with a reference, and the answer must match the decision', async () => {
  const sent: unknown[] = [], access = (review: boolean) => ({ state: 'ready' as const, access: { roles: ['application_reviewer'], capabilities: { read: true, reviewApplications: review } } as unknown as AdminAccess });
  const run = (form: Record<string, string>, reply = () => Response.json({ contract, id, status: form.decision, changed: true }), review = true) =>
    handleCompanyReview(post('/admin/outside-companies/action', form), origin, { getAccess: async () => access(review), api: async (url, init) => { sent.push([url, init.body]); return reply(); } });
  const notice = async (...args: Parameters<typeof run>) => new URL((await run(...args)).headers.get('location')!).searchParams.get('notice');
  const form = { kind: 'company', id, decision: 'approved', reference: 'ticket:123' };
  assert.equal(await notice(form), 'approved');
  assert.deepEqual(sent.at(-1), [`/v1/admin/company-checks/${id}/decision`, { decision: 'approved', reference: 'ticket:123' }]);
  assert.equal(await notice({ ...form, kind: 'request', decision: 'rejected' }), 'rejected');
  assert.equal((sent.at(-1) as [string])[0], `/v1/admin/sharing-requests/${id}/decision`);
  assert.equal(await notice(form, () => Response.json({ contract, id, status: 'rejected', changed: true })), 'unavailable');
  assert.equal(await notice(form, () => Response.json({ error: 'independent_reviewer_required' }, { status: 403 })), 'independent_reviewer_required');
  const calls = sent.length;
  assert.equal(await notice({ ...form, reference: 'x' }), 'invalid_reference');
  assert.equal((await run(form, undefined, false)).status, 403);
  for (const bad of [{ ...form, kind: 'other' }, { ...form, decision: 'maybe' }, { ...form, personId: id }]) assert.equal((await run(bad)).status, 400);
  assert.equal(sent.length, calls);
});

test('a reviewer accepts an app and an application operator opens it, each on the version they read (EXT-003)', async () => {
  const sent: unknown[] = [];
  const run = (form: Record<string, string>, may: { review: boolean; activate: boolean }, reply = () => Response.json({ contract, id, decision: form.decision, version: '4' })) =>
    handleCompanyReview(post('/admin/outside-companies/action', form), origin, { getAccess: async () => ({ state: 'ready' as const,
      access: { roles: [], capabilities: { read: true, reviewApplications: may.review, activateApplications: may.activate } } as unknown as AdminAccess }), api: async (url, init) => { sent.push([url, init.body]); return reply(); } });
  const notice = async (...args: Parameters<typeof run>) => new URL((await run(...args)).headers.get('location')!).searchParams.get('notice');
  const form = { kind: 'app', id, version: '3', decision: 'accept', reference: 'ticket:123' }, reviewer = { review: true, activate: false }, operator = { review: false, activate: true };
  assert.equal(await notice(form, reviewer), 'accept');
  assert.deepEqual(sent.at(-1), [`/v1/admin/outside-apps/${id}/decision`, { decision: 'accept', reference: 'ticket:123', expectedVersion: '3' }]);
  assert.equal(await notice({ ...form, decision: 'activate' }, operator), 'activate');
  assert.equal(await notice({ ...form, decision: 'activate' }, operator, () => Response.json({ error: 'company_check_required' }, { status: 409 })), 'company_check_required');
  assert.equal(await notice(form, reviewer, () => Response.json({ contract, id, decision: 'return', version: '4' })), 'unavailable');
  const calls = sent.length;
  assert.equal((await run({ ...form, decision: 'activate' }, reviewer)).status, 403);
  assert.equal((await run(form, operator)).status, 403);
  for (const bad of [{ ...form, decision: 'approved' }, { ...form, version: 'x' }, { ...form, kind: 'company' }]) assert.equal((await run(bad, { review: true, activate: true })).status, 400, JSON.stringify(bad));
  assert.equal(sent.length, calls);
});
