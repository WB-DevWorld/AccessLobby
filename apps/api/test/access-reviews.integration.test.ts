import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { AccessReviewScheduler } from '../src/access-review-scheduler.js';
import { AccessReviewStore } from '../src/access-reviews.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function fixture() {
  const f = await companyAccessFixture();
  const reviews = new AccessReviewStore(f.pool);
  const james = await f.termOf(f.a.id, f.aOwner);
  const owner = (await f.pool.query<{ id: string }>('SELECT id FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2 AND ended_at IS NULL',
    [f.companyA.id, f.aOwner])).rows[0]!.id;
  const add = async (termId: string, capability: 'studio.write' | 'finance' | 'project.read') =>
    (await f.assignments.addReason(f.aOwner, f.a.id, { termId, capability, expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: inDays(60), source: { kind: 'direct' } })).id;
  const write = await add(james, 'studio.write'), finance = await add(james, 'finance'), ownerFinance = await add(owner, 'finance');
  return { ...f, reviews, jamesTerm: james, write, finance, ownerFinance };
}

test('a review snapshots every open reason; reviewers keep or end each, never their own (AREV-001)', live, async () => {
  const f = await fixture();
  try {
    for (const body of [{}, { title: 'Q1', dueInDays: 0, onMissed: 'keep' }, { title: 'Q1', dueInDays: 14, onMissed: 'maybe' }]) {
      await assert.rejects(f.reviews.start(f.aOwner, f.a.id, body), refused(400, 'invalid_access_review'));
    }
    await assert.rejects(f.reviews.start(f.james, f.a.id, { title: 'Q1', dueInDays: 14, onMissed: 'keep' }), refused(404, 'installation_not_found'));
    await assert.rejects(f.reviews.start(f.bOwner, f.a.id, { title: 'Q1', dueInDays: 14, onMissed: 'keep' }), refused(404, 'installation_not_found'));
    const started = await f.reviews.start(f.aOwner, f.a.id, { title: 'First quarter review', dueInDays: 14, onMissed: 'keep' });
    assert.equal(started.review.itemCount, 3); assert.equal(started.review.decided, 0);
    await assert.rejects(f.reviews.start(f.aOwner, f.a.id, { title: 'Another', dueInDays: 14, onMissed: 'keep' }), refused(409, 'access_review_open'));
    const id = started.review.id;

    await assert.rejects(f.reviews.decideItem(f.aOwner, f.a.id, id, f.ownerFinance, { decision: 'keep' }), refused(403, 'own_access_review'));
    await f.reviews.decideItem(f.aOwner, f.a.id, id, f.write, { decision: 'keep' });
    const ended = await f.reviews.decideItem(f.aOwner, f.a.id, id, f.finance, { decision: 'end' });
    assert.equal(ended.items.find(i => i.assignmentId === f.finance)!.stillOpen, false);
    assert.equal((await f.reasons(f.a.id, f.jamesTerm, 'finance')).length, 0, 'Ending in a review ends the reason at once');
    assert.equal((await f.reasons(f.a.id, f.jamesTerm, 'studio.write')).length, 1);
    await assert.rejects(f.reviews.decideItem(f.aOwner, f.a.id, id, f.write, { decision: 'end' }), refused(409, 'review_item_decided'));
    // The owner's own reason is still undecided, and the due date has not come.
    await assert.rejects(f.reviews.close(f.aOwner, f.a.id, id), refused(409, 'access_review_incomplete'));
    // A second administrator reviews the owner's reason, then the review closes.
    await f.pool.query("UPDATE organization_memberships SET role='administrator' WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.james]);
    await assert.rejects(f.reviews.decideItem(f.james, f.a.id, id, f.write, { decision: 'keep' }), refused(403, 'own_access_review'));
    await f.reviews.decideItem(f.james, f.a.id, id, f.ownerFinance, { decision: 'keep' });
    const closed = await f.reviews.close(f.aOwner, f.a.id, id);
    assert.equal(closed.review.state, 'closed'); assert.equal(closed.review.decided, 3);
    await assert.rejects(f.reviews.decideItem(f.james, f.a.id, id, f.write, { decision: 'end' }), refused(409, 'access_review_closed'));
    await assert.rejects(f.pool.query("UPDATE access_review_items SET decision='end' WHERE review_id=$1", [id]), (e: { code?: string }) => e.code === '55000');
    await assert.rejects(f.pool.query('DELETE FROM access_reviews WHERE id=$1', [id]), (e: { code?: string }) => e.code === '55000');
    assert.deepEqual((await f.reviews.listReviews(f.aOwner, f.a.id)).reviews.map(r => r.state), ['closed']);
    const kinds = (await f.pool.query<{ kind: string }>(`SELECT kind FROM authority_events WHERE scope_kind='installation' AND scope_id=$1
      AND kind LIKE 'access_review.%' ORDER BY revision`, [f.a.id])).rows.map(r => r.kind);
    assert.deepEqual(kinds, ['access_review.started', 'access_review.closed']);
  } finally { await f.close(); }
});

test('after the due date, unreviewed reasons follow the rule chosen at the start (AREV-001)', live, async () => {
  const f = await fixture();
  try {
    const started = await f.reviews.start(f.aOwner, f.a.id, { title: 'Strict review', dueInDays: 7, onMissed: 'end' });
    await f.reviews.decideItem(f.aOwner, f.a.id, started.review.id, f.write, { decision: 'keep' });
    await f.pool.query('ALTER TABLE access_reviews DISABLE TRIGGER access_reviews_guard');
    await f.pool.query("UPDATE access_reviews SET created_at=now()-interval '8 days',due_at=now()-interval '1 day' WHERE id=$1", [started.review.id]);
    await f.pool.query('ALTER TABLE access_reviews ENABLE TRIGGER access_reviews_guard');
    const closed = await f.reviews.close(f.aOwner, f.a.id, started.review.id);
    const missed = closed.items.filter(i => i.missed);
    assert.deepEqual(missed.map(i => i.assignmentId).sort(), [f.finance, f.ownerFinance].sort());
    assert.ok(missed.every(i => i.decision === 'end' && !i.stillOpen));
    assert.equal((await f.reasons(f.a.id, f.jamesTerm, 'studio.write')).length, 1, 'The reviewed reason stays');
    assert.equal((await f.reasons(f.a.id, f.jamesTerm, 'finance')).length, 0);
  } finally { await f.close(); }
});

test('a schedule starts a review every N days by itself, and an overdue review closes by itself with its rule (AREV-002)', live, async () => {
  const f = await fixture();
  try {
    const scheduler = new AccessReviewScheduler(f.pool);
    const schedule = { title: 'Monthly review', everyDays: 30, dueInDays: 7, onMissed: 'end' };
    for (const body of [{}, { ...schedule, everyDays: 29 }, { ...schedule, everyDays: 366 }, { ...schedule, dueInDays: 30 }, { ...schedule, onMissed: 'maybe' },
      { ...schedule, extra: 1 }]) {
      await assert.rejects(f.reviews.setSchedule(f.aOwner, f.a.id, body), refused(400, 'invalid_review_schedule'));
    }
    await assert.rejects(f.reviews.setSchedule(f.james, f.a.id, schedule), refused(404, 'installation_not_found'));
    await assert.rejects(f.reviews.setSchedule(f.bOwner, f.a.id, schedule), refused(404, 'installation_not_found'));
    await assert.rejects(f.reviews.endSchedule(f.aOwner, f.a.id), refused(404, 'review_schedule_not_found'));
    const set = await f.reviews.setSchedule(f.aOwner, f.a.id, schedule);
    assert.equal(set.schedule.everyDays, 30);

    // The first pass starts the first review and moves the next start 30 days on.
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 1 });
    let list = await f.reviews.listReviews(f.aOwner, f.a.id);
    assert.equal(list.reviews.length, 1); assert.equal(list.reviews[0]!.scheduled, true); assert.equal(list.reviews[0]!.state, 'open');
    assert.ok(Date.parse(list.schedule!.nextStartAt) > Date.now() + 29 * 86_400_000);
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 0 }, 'Nothing is due yet');
    const first = list.reviews[0]!.id;
    await f.reviews.decideItem(f.aOwner, f.a.id, first, f.write, { decision: 'keep' });

    // The due date passes with two items unreviewed; the rule ends them, with no person named as closer.
    await f.pool.query('ALTER TABLE access_reviews DISABLE TRIGGER access_reviews_guard');
    await f.pool.query("UPDATE access_reviews SET created_at=now()-interval '8 days',due_at=now()-interval '1 day' WHERE id=$1", [first]);
    await f.pool.query('ALTER TABLE access_reviews ENABLE TRIGGER access_reviews_guard');
    assert.deepEqual(await scheduler.runOnce(), { closed: 1, started: 0 });
    const detail = await f.reviews.reviewDetail(f.aOwner, f.a.id, first);
    assert.equal(detail.review.state, 'closed'); assert.equal(detail.review.closedAutomatically, true);
    assert.equal((await f.reasons(f.a.id, f.jamesTerm, 'studio.write')).length, 1, 'The reviewed reason stays');
    assert.equal((await f.reasons(f.a.id, f.jamesTerm, 'finance')).length, 0, 'Unreviewed reasons ended by the rule');

    // Its next time comes, long overdue: one review starts and the next start is again in the future.
    await f.pool.query('ALTER TABLE access_review_schedules DISABLE TRIGGER access_review_schedules_guard');
    await f.pool.query("UPDATE access_review_schedules SET next_start_at=now()-interval '75 days' WHERE installation_id=$1 AND ended_at IS NULL", [f.a.id]);
    await f.pool.query('ALTER TABLE access_review_schedules ENABLE TRIGGER access_review_schedules_guard');
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 1 });
    list = await f.reviews.listReviews(f.aOwner, f.a.id);
    assert.deepEqual(list.reviews.map(r => r.state), ['open', 'closed']);
    assert.ok(Date.parse(list.schedule!.nextStartAt) > Date.now());
    assert.equal((await f.reviews.reviewDetail(f.aOwner, f.a.id, list.reviews[0]!.id)).review.itemCount, 1, 'Only the reason still open: the rule ended the other two');

    // Schedules only move forward, end once and are never deleted.
    await assert.rejects(f.pool.query("UPDATE access_review_schedules SET next_start_at=now()-interval '400 days' WHERE installation_id=$1", [f.a.id]),
      (e: { code?: string }) => e.code === '55000');
    await assert.rejects(f.pool.query('DELETE FROM access_review_schedules WHERE installation_id=$1', [f.a.id]), (e: { code?: string }) => e.code === '55000');
    assert.equal((await f.reviews.endSchedule(f.aOwner, f.a.id)).schedule, null);
    assert.equal((await f.reviews.listReviews(f.aOwner, f.a.id)).schedule, null);
    const kinds = (await f.pool.query<{ kind: string }>(`SELECT kind FROM authority_events WHERE scope_kind='installation' AND scope_id=$1
      AND kind LIKE 'access_review_schedule.%' ORDER BY revision`, [f.a.id])).rows.map(r => r.kind);
    assert.deepEqual(kinds, ['access_review_schedule.set', 'access_review_schedule.ended']);
  } finally { await f.close(); }
});
