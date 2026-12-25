import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError } from './applications.js';
import { OrganizationAssignmentStore } from './organization-assignments.js';
import { validId } from './organizations.js';

/** AREV-001. A customer's owners and administrators review every open
 * reason in an installation, keeping or ending each by a due date. Nobody
 * decides on their own access. Closing applies the chosen rule (keep or end)
 * to what was not reviewed, and only after the due date. */
export const accessReviewsContract = 'accesslobby.access-reviews.v0.1' as const;
const maxItems = 2000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const keysWithin = (body: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every(key => key in body) && Object.keys(body).every(key => required.includes(key) || optional.includes(key));

function startInput(value: unknown) {
  const body = object(value);
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!body || !keysWithin(body, ['title', 'dueInDays', 'onMissed']) || title.length < 2 || title.length > 100 ||
      /[\u0000-\u001f\u007f]/.test(title) || !Number.isInteger(body.dueInDays) || (body.dueInDays as number) < 1 ||
      (body.dueInDays as number) > 90 || (body.onMissed !== 'keep' && body.onMissed !== 'end')) return fail(400, 'invalid_access_review');
  return { title, days: body.dueInDays as number, onMissed: body.onMissed };
}
function scheduleInput(value: unknown) {
  const body = object(value);
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  const every = body?.everyDays, due = body?.dueInDays;
  if (!body || !keysWithin(body, ['title', 'everyDays', 'dueInDays', 'onMissed']) || title.length < 2 || title.length > 100 ||
      /[\u0000-\u001f\u007f]/.test(title) || !Number.isInteger(every) || (every as number) < 30 || (every as number) > 365 ||
      !Number.isInteger(due) || (due as number) < 1 || (due as number) > 90 || (due as number) >= (every as number) ||
      (body.onMissed !== 'keep' && body.onMissed !== 'end')) return fail(400, 'invalid_review_schedule');
  return { title, every: every as number, due: due as number, onMissed: body.onMissed };
}
function decisionInput(value: unknown) {
  const body = object(value);
  if (!body || !keysWithin(body, ['decision']) || (body.decision !== 'keep' && body.decision !== 'end')) return fail(400, 'invalid_review_decision');
  return body.decision;
}

type ReviewRow = { id: string; title: string; on_missed: string; due_at: Date; state: string; created_by: string; created_at: Date;
  closed_by: string | null; closed_at: Date | null; schedule_id: string | null };
const reviewColumns = 'id,title,on_missed,due_at,state,created_by,created_at,closed_by,closed_at,schedule_id';
// AREV-002: a review a schedule started says so; one closed at its due date by itself has no closer.
const reviewView = (row: ReviewRow) => ({ id: row.id, title: row.title, onMissed: row.on_missed, dueAt: row.due_at.toISOString(),
  state: row.state, createdBy: row.created_by, createdAt: row.created_at.toISOString(), scheduled: row.schedule_id !== null,
  ...(row.closed_at ? { closedBy: row.closed_by, closedAt: row.closed_at.toISOString(), closedAutomatically: row.closed_by === null } : {}) });
type ScheduleRow = { id: string; title: string; every_days: number; due_in_days: number; on_missed: string; next_start_at: Date;
  created_by: string; created_at: Date };
const scheduleColumns = 'id,title,every_days,due_in_days,on_missed,next_start_at,created_by,created_at';
const scheduleView = (row: ScheduleRow) => ({ id: row.id, title: row.title, everyDays: row.every_days, dueInDays: row.due_in_days,
  onMissed: row.on_missed, nextStartAt: row.next_start_at.toISOString(), createdBy: row.created_by, createdAt: row.created_at.toISOString() });

export class AccessReviewStore extends OrganizationAssignmentStore {
  private async review(db: PoolClient, installationId: string, reviewId: string, lock = false) {
    if (!validId(reviewId)) return fail(404, 'access_review_not_found');
    const row = (await db.query<ReviewRow>(`SELECT ${reviewColumns}
      FROM access_reviews WHERE id=$1 AND installation_id=$2${lock ? ' FOR UPDATE' : ''}`, [reviewId, installationId])).rows[0];
    if (!row) return fail(404, 'access_review_not_found');
    return row;
  }

  async start(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = startInput(value);
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor, 'UPDATE');
      const open = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM organization_assignments
        WHERE installation_id=$1 AND ended_at IS NULL`, [installation.id])).rows[0]!.count;
      if (open > maxItems) return fail(409, 'access_review_too_large');
      const id = randomUUID();
      try {
        await db.query(`INSERT INTO access_reviews(id,installation_id,organization_id,title,on_missed,due_at,created_by)
          VALUES($1,$2,$3,$4,$5,clock_timestamp()+make_interval(days => $6),$7)`,
        [id, installation.id, installation.organization_id, input.title, input.onMissed, input.days, actor]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'access_review_open');
        throw error;
      }
      // The snapshot: every reason open now. Reasons added later wait for the next review.
      await db.query(`INSERT INTO access_review_items(review_id,assignment_id,term_id,capability)
        SELECT $1,id,term_id,capability FROM organization_assignments WHERE installation_id=$2 AND ended_at IS NULL`, [id, installation.id]);
      return this.detailIn(db, installation.id, id);
    });
  }

  private async detailIn(db: PoolClient, installationId: string, reviewId: string) {
    const review = await this.review(db, installationId, reviewId);
    const items = (await db.query<{ assignment_id: string; term_id: string; person_id: string; capability: string; source_kind: string;
      expires_at: Date; assignment_ended: boolean; decision: string | null; missed: boolean; decided_by: string | null; decided_at: Date | null }>(
      `SELECT i.assignment_id,i.term_id,p.person_id,i.capability,a.source_kind,a.expires_at,(a.ended_at IS NOT NULL) AS assignment_ended,
        i.decision,i.missed,i.decided_by,i.decided_at FROM access_review_items i
        JOIN organization_assignments a ON a.id=i.assignment_id JOIN organization_membership_periods p ON p.id=i.term_id
        WHERE i.review_id=$1 ORDER BY p.person_id,i.capability,i.assignment_id`, [reviewId])).rows;
    const decided = items.filter(item => item.decision !== null).length;
    return { contract: accessReviewsContract, installationId, review: { ...reviewView(review), itemCount: items.length, decided },
      items: items.map(item => ({ assignmentId: item.assignment_id, termId: item.term_id, personId: item.person_id, capability: item.capability,
        sourceKind: item.source_kind, expiresAt: item.expires_at.toISOString(), stillOpen: !item.assignment_ended,
        decision: item.decision, missed: item.missed,
        ...(item.decided_at ? { decidedBy: item.decided_by, decidedAt: item.decided_at.toISOString() } : {}) })) };
  }

  async reviewDetail(actor: string, installationId: string, reviewId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      return this.detailIn(db, installation.id, reviewId);
    });
  }

  async listReviews(actor: string, installationId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const rows = (await db.query<ReviewRow>(`SELECT ${reviewColumns}
        FROM access_reviews WHERE installation_id=$1 ORDER BY created_at DESC,id LIMIT 20`, [installation.id])).rows;
      const schedule = (await db.query<ScheduleRow>(`SELECT ${scheduleColumns} FROM access_review_schedules
        WHERE installation_id=$1 AND ended_at IS NULL`, [installation.id])).rows[0];
      return { contract: accessReviewsContract, installationId: installation.id, reviews: rows.map(reviewView),
        schedule: schedule ? scheduleView(schedule) : null };
    });
  }

  /** Keep or end one reason. Ending it ends the reason itself, at once. */
  async decideItem(actor: string, installationId: string, reviewId: string, assignmentId: string, value: unknown, auth?: AuthenticatedSubject) {
    const decision = decisionInput(value);
    if (!validId(assignmentId)) return fail(404, 'review_item_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const review = await this.review(db, installation.id, reviewId, true);
      if (review.state !== 'open') return fail(409, 'access_review_closed');
      const item = (await db.query<{ decision: string | null; person_id: string }>(`SELECT i.decision,p.person_id FROM access_review_items i
        JOIN organization_membership_periods p ON p.id=i.term_id WHERE i.review_id=$1 AND i.assignment_id=$2 FOR UPDATE OF i`,
      [reviewId, assignmentId])).rows[0];
      if (!item) return fail(404, 'review_item_not_found');
      if (item.person_id === actor.toLowerCase()) return fail(403, 'own_access_review');
      if (item.decision !== null) return fail(409, 'review_item_decided');
      await db.query(`UPDATE access_review_items SET decision=$3,decided_by=$4,decided_at=clock_timestamp() WHERE review_id=$1 AND assignment_id=$2`,
        [reviewId, assignmentId, decision, actor]);
      if (decision === 'end') {
        await db.query(`UPDATE organization_assignments SET ended_at=clock_timestamp(),ended_by=$2,end_reason='ended'
          WHERE id=$1 AND ended_at IS NULL`, [assignmentId, actor]);
      }
      return this.detailIn(db, installation.id, reviewId);
    });
  }

  /** AREV-002: start a review every N days by itself. Setting a new schedule replaces the current one;
   * the first review starts at the next run unless one is open. */
  async setSchedule(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = scheduleInput(value);
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor, 'UPDATE');
      await db.query(`UPDATE access_review_schedules SET ended_at=clock_timestamp(),ended_by=$2 WHERE installation_id=$1 AND ended_at IS NULL`,
        [installation.id, actor]);
      const row = (await db.query<ScheduleRow>(`INSERT INTO access_review_schedules(id,installation_id,organization_id,title,every_days,due_in_days,on_missed,
          next_start_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),$8) RETURNING ${scheduleColumns}`,
      [randomUUID(), installation.id, installation.organization_id, input.title, input.every, input.due, input.onMissed, actor])).rows[0]!;
      return { contract: accessReviewsContract, installationId: installation.id, schedule: scheduleView(row) };
    });
  }

  async endSchedule(actor: string, installationId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor, 'UPDATE');
      const ended = await db.query(`UPDATE access_review_schedules SET ended_at=clock_timestamp(),ended_by=$2 WHERE installation_id=$1 AND ended_at IS NULL`,
        [installation.id, actor]);
      if (!ended.rowCount) return fail(404, 'review_schedule_not_found');
      return { contract: accessReviewsContract, installationId: installation.id, schedule: null };
    });
  }

  /** Close when every item is decided, or after the due date with the chosen rule for the rest. */
  async close(actor: string, installationId: string, reviewId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const review = await this.review(db, installation.id, reviewId, true);
      if (review.state !== 'open') return fail(409, 'access_review_closed');
      const pending = (await db.query<{ assignment_id: string }>(`SELECT assignment_id FROM access_review_items
        WHERE review_id=$1 AND decision IS NULL FOR UPDATE`, [reviewId])).rows.map(row => row.assignment_id);
      if (pending.length && review.due_at.getTime() > Date.now()) return fail(409, 'access_review_incomplete');
      if (pending.length) {
        await db.query(`UPDATE access_review_items SET decision=$2,missed=true,decided_at=clock_timestamp()
          WHERE review_id=$1 AND decision IS NULL`, [reviewId, review.on_missed]);
        if (review.on_missed === 'end') {
          await db.query(`UPDATE organization_assignments SET ended_at=clock_timestamp(),ended_by=$2,end_reason='ended'
            WHERE id=ANY($1::uuid[]) AND ended_at IS NULL`, [pending, actor]);
        }
      }
      await db.query(`UPDATE access_reviews SET state='closed',closed_by=$2,closed_at=clock_timestamp() WHERE id=$1`, [reviewId, actor]);
      return this.detailIn(db, installation.id, reviewId);
    });
  }
}
