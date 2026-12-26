import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessReviewsContract, companyAccessNotices, delegationsContract, handleCompanyAppsAction, jobRulesContract, participantsContract } from '../lib/company-access';
import { handleGovernanceAction, handlePeopleAction, parseDelegations, parseJobRules, parseMemberJobs, parseParticipants, parseReviewDetail,
  parseReviews, parseReviewsPage } from '../lib/company-governance';

const org = '1f2e3d4c-5b6a-4789-8abc-def012345678', inst = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111';
const person = '9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d', other = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const review = '2b3c4d5e-6f70-4a81-9b92-a3b4c5d6e7f8', item = '3c4d5e6f-7081-4a92-8ba3-b4c5d6e7f809';
const origin = 'https://accesslobby.example.test';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function post(path: string, fields: [string, string][], from = origin) {
  return new Request(origin + path, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields) });
}
const location = (response: Response) => { const url = new URL(response.headers.get('location')!); return url.pathname + url.search; };
const summary = { id: review, title: 'Quarterly', onMissed: 'keep', dueAt: '2027-01-05T00:00:00Z', state: 'open', createdBy: person, createdAt: '2026-12-22T00:00:00Z' };

test('governance reads are bound to their contract and scope, and never read as empty', () => {
  assert.equal(parseReviews({ contract: accessReviewsContract, installationId: inst, reviews: [summary] }, inst)?.[0]?.title, 'Quarterly');
  assert.equal(parseReviews({ contract: accessReviewsContract, installationId: org, reviews: [summary] }, inst), null, 'another app');
  assert.equal(parseReviews({ contract: accessReviewsContract, installationId: inst, reviews: [{ ...summary, state: 'draft' }] }, inst), null);
  const detail = { contract: accessReviewsContract, installationId: inst, review: { ...summary, itemCount: 1, decided: 0 },
    items: [{ assignmentId: item, termId: other, personId: person, capability: 'finance', sourceKind: 'direct', expiresAt: '2027-01-22T00:00:00Z',
      stillOpen: true, decision: null, missed: false }] };
  assert.equal(parseReviewDetail(detail, inst, review)?.items[0]?.decision, null);
  assert.equal(parseReviewDetail(detail, inst, item), null, 'another review');
  assert.equal(parseReviewDetail({ ...detail, items: [{ ...detail.items[0], decision: 'maybe' }] }, inst, review), null);
  const rules = { contract: jobRulesContract, installationId: inst, rules: [{ id: item, job: 'sales', groupId: other, capabilities: ['finance'], days: 90,
    createdAt: '2026-12-22T00:00:00Z', members: 2, renews: false, endingSoon: 1, firstEnd: '2027-01-02T00:00:00Z' }] };
  assert.equal(parseJobRules(rules, inst)?.[0]?.members, 2);
  assert.equal(parseJobRules(rules, inst)?.[0]?.endingSoon, 1);
  for (const bad of [{ renews: 'no' }, { endingSoon: 1.5 }, { firstEnd: 'soon' }, { renews: undefined }]) {
    assert.equal(parseJobRules({ ...rules, rules: [{ ...rules.rules[0], ...bad }] }, inst), null, 'renewal fields are checked (RENEW-001)');
  }
  assert.equal(parseJobRules({ ...rules, rules: [{ ...rules.rules[0], capabilities: ['admin'] }] }, inst), null);
  assert.equal(parseMemberJobs({ contract: jobRulesContract, organizationId: org, asOf: '2026-12-22T01:00:00.000Z', jobs: [{ personId: person, termId: other, job: 'Sales', since: '2026-12-22T00:00:00Z' }] }, org)?.jobs[0]?.job, 'Sales');
  assert.equal(parseMemberJobs({ contract: jobRulesContract, organizationId: org }, org), null);
  const guest = { termId: other, personId: person, kind: 'supplier', supplierName: 'Acme', sponsorPersonId: other, endsAt: '2027-01-22T00:00:00Z', ended: false,
    setAt: '2026-12-22T00:00:00Z' };
  assert.equal(parseParticipants({ contract: participantsContract, organizationId: org, participants: [guest] }, org)?.[0]?.supplierName, 'Acme');
  assert.equal(parseParticipants({ contract: participantsContract, organizationId: org, participants: [{ ...guest, supplierName: undefined }] }, org), null,
    'a supplier always names the supplier');
  const lent = { id: item, delegatorPersonId: person, delegatePersonId: other, capability: 'finance', startsAt: '2026-12-22T00:00:00Z', endsAt: '2026-12-29T00:00:00Z' };
  assert.equal(parseDelegations({ contract: delegationsContract, installationId: inst, delegations: [lent] }, inst)?.length, 1);
  assert.equal(parseDelegations({ contract: 'other', installationId: inst, delegations: [lent] }, inst), null);
});

test('reviews, rules and lending forward only checked fields, and show refusals instead of a false success', async () => {
  const calls: { path: string; body?: object }[] = [];
  const api = async (path: string, init?: { method?: string; body?: object }) => {
    calls.push({ path, ...(init?.body ? { body: init.body } : {}) });
    if (path.endsWith('/access-reviews')) return json({ contract: accessReviewsContract, installationId: inst, review: { ...summary, itemCount: 0, decided: 0 }, items: [] });
    if (path.endsWith('/decision')) return json({ error: 'own_access_review' }, 403);
    if (path.endsWith('/close')) return json({ contract: accessReviewsContract, review: { ...summary, state: 'closed' } });
    if (path.endsWith('/job-rules')) return json({ contract: jobRulesContract, rule: { id: item }, changed: true });
    if (path.endsWith('/renew')) return json({ contract: 'accesslobby.rule-renewals.v0.1', kind: 'job', ruleId: item, renewed: 2, people: 1, changed: true });
    if (path.includes('/delegations/') && path.endsWith('/end')) return json({ contract: delegationsContract, id: item, changed: true });
    if (path.endsWith('/delegations')) return json({ contract: delegationsContract, delegation: { id: item, delegatePersonId: other }, changed: true });
    return json({ error: 'nope' }, 500);
  };
  const deps = { hasSession: async () => true, api };
  const action = `/organizations/${org}/apps/${inst}/governance`, page = `/organizations/${org}/apps/${inst}`;
  let response = await handleGovernanceAction(post(action, [['intent', 'start-review'], ['title', 'Quarterly'], ['dueInDays', '14'], ['onMissed', 'end']]), origin, org, inst, deps);
  assert.equal(location(response), `${page}/reviews?review=${review}&notice=review_started`);
  assert.deepEqual(calls.at(-1)?.body, { title: 'Quarterly', dueInDays: 14, onMissed: 'end' });
  response = await handleGovernanceAction(post(action, [['intent', 'review-item'], ['reviewId', review], ['assignmentId', item], ['decision', 'keep']]), origin, org, inst, deps);
  assert.equal(location(response), `${page}/reviews?review=${review}&notice=own_access_review`);
  response = await handleGovernanceAction(post(action, [['intent', 'close-review'], ['reviewId', review]]), origin, org, inst, deps);
  assert.equal(location(response), `${page}/reviews?review=${review}&notice=review_closed`);
  response = await handleGovernanceAction(post(action, [['intent', 'add-rule'], ['job', 'Sales'], ['groupId', other], ['days', '90'], ['capability', 'finance'],
    ['capability', 'sales.read']]), origin, org, inst, deps);
  assert.equal(location(response), `${page}/rules?notice=rule_added`);
  assert.deepEqual(calls.at(-1)?.body, { job: 'Sales', groupId: other, capabilities: ['finance', 'sales.read'], days: 90, renews: false });
  response = await handleGovernanceAction(post(action, [['intent', 'add-rule'], ['job', 'Sales'], ['groupId', other], ['days', '90'], ['capability', 'finance'],
    ['renews', 'yes']]), origin, org, inst, deps);
  assert.deepEqual(calls.at(-1)?.body, { job: 'Sales', groupId: other, capabilities: ['finance'], days: 90, renews: true });
  response = await handleGovernanceAction(post(action, [['intent', 'add-rule'], ['job', 'Sales'], ['groupId', other], ['days', '90'], ['capability', 'finance'],
    ['renews', 'always']]), origin, org, inst, deps);
  assert.equal(location(response), `${page}/rules?notice=invalid`);
  response = await handleGovernanceAction(post(action, [['intent', 'renew-rule'], ['ruleId', item]]), origin, org, inst, deps);
  assert.equal(calls.at(-1)?.path, `/v1/organization-installations/${inst}/job-rules/${item}/renew`);
  assert.equal(location(response), `${page}/rules?notice=rule_renewed`);
  const before = calls.length;
  response = await handleGovernanceAction(post(action, [['intent', 'add-rule'], ['job', 'Sales'], ['groupId', other], ['days', '90'], ['capability', 'admin']]), origin, org, inst, deps);
  assert.equal(location(response), `${page}/rules?notice=invalid`);
  response = await handleGovernanceAction(post(action, [['intent', 'start-review'], ['title', 'Q'], ['dueInDays', '14'], ['onMissed', 'end'], ['extra', '1']]), origin, org, inst, deps);
  assert.equal(response.status, 400, 'unknown fields are refused');
  response = await handleGovernanceAction(post(action, [['intent', 'close-review'], ['reviewId', review]], 'https://evil.example'), origin, org, inst, deps);
  assert.equal(response.status, 403);
  assert.equal(calls.length, before, 'refused forms never reach the API');
  response = await handleGovernanceAction(post(action, [['intent', 'end-delegation'], ['delegationId', item]]), origin, org, inst, deps);
  assert.equal(location(response), `${page}?notice=lend_ended`);

  response = await handleCompanyAppsAction(post(`/organizations/${org}/apps/action`, [['intent', 'lend'], ['installationId', inst], ['personId', other],
    ['capability', 'finance'], ['days', '7']]), origin, org, deps);
  assert.equal(location(response), `/organizations/${org}/apps?notice=lent`);
  const body = calls.at(-1)?.body as { delegatePersonId: string; capability: string; endsAt: string; startsAt?: string };
  assert.equal(body.delegatePersonId, other);
  assert.equal(body.startsAt, undefined, 'starting now sends no start');
  assert.ok(Date.parse(body.endsAt) - Date.now() < 7 * 86_400_000 && Date.parse(body.endsAt) - Date.now() > 6.9 * 86_400_000);
  response = await handleCompanyAppsAction(post(`/organizations/${org}/apps/action`, [['intent', 'lend'], ['installationId', inst], ['personId', other],
    ['capability', 'finance'], ['days', '31']]), origin, org, deps);
  assert.equal(location(response), `/organizations/${org}/apps?notice=invalid_delegation`);
});

test('jobs and guests: an empty job clears it, a supplier needs a name, a guest needs a sponsor and an end date', async () => {
  const calls: { path: string; body?: object }[] = [];
  const api = async (path: string, init?: { method?: string; body?: object }) => {
    calls.push({ path, ...(init?.body ? { body: init.body } : {}) });
    if (path.endsWith('/job') && (init?.body as { job?: string }).job === 'Tester') return json({ error: 'stale_member_job' }, 409);
    if (path.endsWith('/job')) return json({ contract: jobRulesContract, personId: person, job: null, changed: true });
    if (path.endsWith('/participation')) return json({ contract: participantsContract, personId: person, participation: { kind: 'guest' }, changed: true });
    return json({ error: 'nope' }, 500);
  };
  const deps = { hasSession: async () => true, api }, action = `/organizations/${org}/apps/people/action`, seenAt = '2026-12-22T01:00:00.000Z', page = `/organizations/${org}/apps/people`;
  let response = await handlePeopleAction(post(action, [['intent', 'job'], ['personId', person], ['job', ''], ['seenAt', seenAt]]), origin, org, deps);
  assert.equal(location(response), `${page}?notice=job_cleared`);
  assert.deepEqual(calls.at(-1)?.body, { job: null, seenAt });
  response = await handlePeopleAction(post(action, [['intent', 'job'], ['personId', person], ['job', 'Tester'], ['seenAt', seenAt]]), origin, org, deps);
  assert.equal(location(response), `${page}?notice=stale_member_job`);
  assert.match(companyAccessNotices.stale_member_job!, /not saved/);
  assert.equal((await handlePeopleAction(post(action, [['intent', 'job'], ['personId', person], ['job', 'Tester'], ['seenAt', 'x']]), origin, org, deps)).status, 400);
  response = await handlePeopleAction(post(action, [['intent', 'participation'], ['personId', person], ['kind', 'guest'], ['sponsorPersonId', other],
    ['endsOn', '2027-02-01'], ['supplierName', '']]), origin, org, deps);
  assert.equal(location(response), `${page}?notice=participation_set`);
  assert.deepEqual(calls.at(-1)?.body, { kind: 'guest', sponsorPersonId: other, endsAt: '2027-02-01T23:59:00.000Z' });
  const before = calls.length;
  response = await handlePeopleAction(post(action, [['intent', 'participation'], ['personId', person], ['kind', 'supplier'], ['sponsorPersonId', other],
    ['endsOn', '2027-02-01'], ['supplierName', '']]), origin, org, deps);
  assert.equal(location(response), `${page}?notice=invalid`);
  response = await handlePeopleAction(post(action, [['intent', 'participation'], ['personId', person], ['kind', 'guest'], ['endsOn', '2027-02-01']]), origin, org, deps);
  assert.equal(location(response), `${page}?notice=invalid`);
  assert.equal(calls.length, before);
  response = await handlePeopleAction(post(action, [['intent', 'participation'], ['personId', person], ['kind', 'member']]), origin, org, deps);
  assert.equal(location(response), `${page}?notice=participation_cleared`);
});

test('regular reviews: the schedule is read against its contract, and setting one forwards only checked fields (AREV-002)', async () => {
  const plan = { id: item, title: 'Quarterly', everyDays: 90, dueInDays: 14, onMissed: 'end', nextStartAt: '2027-03-01T00:00:00Z', createdBy: person, createdAt: '2026-12-24T00:00:00Z' };
  const page = parseReviewsPage({ contract: accessReviewsContract, installationId: inst, reviews: [{ ...summary, scheduled: true, state: 'closed',
    closedAt: '2027-01-05T00:00:00Z', closedBy: null, closedAutomatically: true }], schedule: plan }, inst)!;
  assert.equal(page.schedule!.everyDays, 90); assert.equal(page.reviews[0]!.scheduled, true); assert.equal(page.reviews[0]!.closedAutomatically, true);
  assert.equal(parseReviewsPage({ contract: accessReviewsContract, installationId: inst, reviews: [], schedule: null }, inst)!.schedule, null);
  assert.equal(parseReviewsPage({ contract: accessReviewsContract, installationId: inst, reviews: [], schedule: { ...plan, everyDays: 7 } }, inst), null,
    'A schedule outside its limits is not shown as if it were fine');

  const calls: { path: string; body?: object }[] = [];
  const api = async (path: string, init?: { method?: string; body?: object }) => {
    calls.push({ path, ...(init?.body ? { body: init.body } : {}) });
    if (path.endsWith('/access-review-schedule')) return json({ contract: accessReviewsContract, installationId: inst, schedule: plan });
    if (path.endsWith('/access-review-schedule/end')) return json({ error: 'review_schedule_not_found' }, 404);
    return json({ error: 'nope' }, 500);
  };
  const deps = { hasSession: async () => true, api };
  const action = `/organizations/${org}/apps/${inst}/governance`, reviews = `/organizations/${org}/apps/${inst}/reviews`;
  const set = (fields: [string, string][]) => handleGovernanceAction(post(action, [['intent', 'set-schedule'], ...fields]), origin, org, inst, deps);
  let response = await set([['title', ' Quarterly '], ['everyDays', '90'], ['dueInDays', '14'], ['onMissed', 'end']]);
  assert.equal(location(response), `${reviews}?notice=schedule_set`);
  assert.deepEqual(calls[0], { path: `/v1/organization-installations/${inst}/access-review-schedule`,
    body: { title: 'Quarterly', everyDays: 90, dueInDays: 14, onMissed: 'end' } });
  for (const fields of [[['title', 'Q1'], ['everyDays', '29'], ['dueInDays', '14'], ['onMissed', 'end']],
    [['title', 'Q1'], ['everyDays', '30'], ['dueInDays', '30'], ['onMissed', 'end']], [['title', 'Q1'], ['everyDays', '90'], ['dueInDays', '14'], ['onMissed', 'maybe']]] as [string, string][][]) {
    assert.equal(location(await set(fields)), `${reviews}?notice=invalid`);
  }
  assert.equal(calls.length, 1, 'Nothing invalid reaches the API');
  response = await handleGovernanceAction(post(action, [['intent', 'end-schedule']]), origin, org, inst, deps);
  assert.equal(location(response), `${reviews}?notice=review_schedule_not_found`);
  assert.equal((await handleGovernanceAction(post(action, [['intent', 'end-schedule'], ['extra', '1']]), origin, org, inst, deps)).status, 400);
});
