import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { handleAdminReview } from '../lib/admin-action';
import { applicationChangeNotices } from '../lib/application-changes';
import { dnsWait } from '../lib/dns-wait';
import { handleEntryRequestWithdrawal, entryRequestContract, myEntryRequestsContract, parseWaitingEntryRequests } from '../lib/entry-requests';
import { ownerProgressCopy } from '../lib/owner-application-progress';
import { ownerRequestNotices } from '../lib/owner-requests';
import { reviewReasons } from '../lib/review-reasons';

const origin = 'https://accesslobby.example.test', id = '18b72d01-8ac8-4afe-b75b-779c2ec09745', hash = 'a'.repeat(64);
const post = (body: string) => new Request(`${origin}/x`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body });

test('a rejection needs a reason that the owner can read, and an approval sends none (REV-001)', async () => {
  const sent: unknown[] = [];
  const review = async (rest: string) => handleAdminReview(post(`intent=review&applicationId=${id}&reference=ticket:1&configurationHash=${hash}&${rest}`), origin, {
    getAccess: async () => ({ state: 'ready', access: { capabilities: { reviewApplications: true } } } as never),
    api: async (_path, init) => { sent.push(init.body); const { decision } = init.body as { decision: string }; return Response.json({ contract: 'accesslobby.admin.v0.1', decision, applicationId: id }); } });
  for (const none of ['decision=rejected', 'decision=rejected&reason=']) assert.match((await review(none)).headers.get('location')!, /notice=review_reason_required$/);
  assert.equal((await review('decision=rejected&reason=because')).status, 400);
  assert.deepEqual(sent, []);
  assert.match((await review('decision=rejected&reason=could_not_try')).headers.get('location')!, /notice=rejected$/);
  assert.match((await review('decision=approved&reason=could_not_try')).headers.get('location')!, /notice=approved$/);
  assert.deepEqual(sent.map(body => (body as { reason?: string }).reason), ['could_not_try', undefined]);
});

test('website, API and database know the same review reasons (REV-001)', () => {
  const api = /reviewReasons = \[([^\]]+)\]/.exec(readFileSync(new URL('../../api/src/application-reviews.ts', import.meta.url), 'utf8'))![1]!;
  const sql = /reason IN\s*\(([^)]+)\)/.exec(readFileSync(new URL('../../api/migrations/101_application_review_reasons.sql', import.meta.url), 'utf8'))![1]!;
  const codes = (text: string) => [...text.matchAll(/'([a-z_]+)'/g)].map(match => match[1]);
  assert.deepEqual(codes(api), Object.keys(reviewReasons)); assert.deepEqual(codes(sql), Object.keys(reviewReasons));
});

test('a text that says "contact support" always comes with the way there', () => {
  for (const [phase, copy] of Object.entries(ownerProgressCopy)) if (/support/i.test(copy.description)) assert.equal(copy.support, true, phase);
});

test('every page gives the same estimate for a new DNS record', () => {
  for (const text of [applicationChangeNotices.origin_proof_missing!, ownerRequestNotices.website_not_found!.text]) assert(text.includes(dnsWait), text);
});

test('a person finds the questions they wait for and takes one back (ENT-001)', async () => {
  const row = { clientId: 'stock-room', name: 'Stock room', requestedAt: '2026-12-26T12:00:00.000Z' };
  assert.deepEqual(parseWaitingEntryRequests({ contract: myEntryRequestsContract, waiting: [row] }), [row]);
  for (const bad of [{ ...row, clientId: '../x' }, { ...row, name: '' }, { ...row, requestedAt: 'soon' }]) assert.equal(parseWaitingEntryRequests({ contract: myEntryRequestsContract, waiting: [bad] }), null);
  const now = (state: object) => ({ contract: entryRequestContract, application: { clientId: 'stock-room', name: 'Stock room' }, personId: id, ...state });
  const back = async (response: () => Response) => (await handleEntryRequestWithdrawal(post(''), origin, 'stock-room', { hasSession: async () => true,
    api: async (path, init) => { assert.deepEqual([path, init.method], ['/v1/entry-requests/stock-room/withdraw', 'POST']); return response(); } })).headers.get('location')?.split('notice=')[1];
  assert.equal(await back(() => Response.json(now({ state: 'can_ask' }))), 'withdrawn');
  assert.equal(await back(() => Response.json({ error: 'entry_request_not_waiting' }, { status: 409 })), 'entry_request_not_waiting');
  for (const unclear of [() => Response.json(now({ state: 'waiting', name: 'Ama', requestedAt: row.requestedAt })), () => Response.json({}), () => { throw new Error('lost'); }])
    assert.equal(await back(unclear), 'unavailable');
});
