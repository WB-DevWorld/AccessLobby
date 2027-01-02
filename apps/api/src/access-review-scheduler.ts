import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { reviewGraceDays } from './organization-suspension.js';

/** AREV-002. Regular access reviews run without anyone opening a page:
 * a review past its due date closes and applies its rule (keep or end) to what
 * nobody reviewed, and a schedule whose time has come starts the next review.
 * Each item is its own short transaction; rows another API instance is
 * working on are skipped (SKIP LOCKED), so running on every instance is safe.
 * ORG-003, OWN-006: while an organization is suspended or frozen nobody there can answer, so its
 * reviews wait, and after that they get some days before what was missed counts. */
const maxItems = 2000;
const batch = 50;
const minute = 60_000;

export class AccessReviewScheduler {
  constructor(private readonly pool: Pool) {}

  private async step(work: (db: PoolClient) => Promise<boolean>): Promise<boolean> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const done = await work(db);
      await db.query('COMMIT');
      return done;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** Close one open review past its due date. Returns false when none is left. */
  private closeOneOverdue() {
    return this.step(async db => {
      const review = (await db.query<{ id: string; on_missed: string }>(`SELECT r.id,r.on_missed FROM access_reviews r
        JOIN organizations o ON o.id=r.organization_id AND o.status='active'
        WHERE r.state='open' AND r.due_at<=clock_timestamp()
          AND NOT COALESCE(o.owners_unfrozen_at>r.created_at AND o.owners_unfrozen_at>clock_timestamp()-make_interval(days => $1),false) AND NOT EXISTS (SELECT 1 FROM organization_standing_changes c
          WHERE c.organization_id=r.organization_id AND c.status='active' AND c.changed_at>r.created_at
            AND c.changed_at>clock_timestamp()-make_interval(days => $1))
        ORDER BY r.due_at,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`, [reviewGraceDays])).rows[0];
      if (!review) return false;
      const pending = (await db.query<{ assignment_id: string }>(`UPDATE access_review_items SET decision=$2,missed=true,decided_at=clock_timestamp()
        WHERE review_id=$1 AND decision IS NULL RETURNING assignment_id`, [review.id, review.on_missed])).rows.map(row => row.assignment_id);
      if (pending.length && review.on_missed === 'end') {
        await db.query(`UPDATE organization_assignments SET ended_at=clock_timestamp(),end_reason='ended'
          WHERE id=ANY($1::uuid[]) AND ended_at IS NULL`, [pending]);
      }
      await db.query(`UPDATE access_reviews SET state='closed',closed_at=clock_timestamp() WHERE id=$1`, [review.id]);
      return true;
    });
  }

  /** Start the next review of one due schedule, or move it on. Returns false when none is due. */
  private startOneDue() {
    return this.step(async db => {
      const schedule = (await db.query<{ id: string; installation_id: string; organization_id: string; title: string; every_days: number;
        due_in_days: number; on_missed: string; created_by: string; state: string }>(
        `SELECT s.id,s.installation_id,s.organization_id,s.title,s.every_days,s.due_in_days,s.on_missed,s.created_by,i.state
          FROM access_review_schedules s JOIN organization_installations i ON i.id=s.installation_id
          JOIN organizations o ON o.id=s.organization_id AND o.status='active'
          WHERE s.ended_at IS NULL AND s.next_start_at<=clock_timestamp() ORDER BY s.next_start_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED`)).rows[0];
      if (!schedule) return false;
      if (schedule.state !== 'confirmed') {
        await db.query('UPDATE access_review_schedules SET ended_at=clock_timestamp() WHERE id=$1', [schedule.id]);
        return true;
      }
      // The next start is always in the future, however long the schedule was not run.
      const next = `next_start_at + make_interval(days => every_days * greatest(1, ceil(extract(epoch FROM clock_timestamp()-next_start_at)/86400.0/every_days)::int))`;
      const open = (await db.query(`SELECT 1 FROM access_reviews WHERE installation_id=$1 AND state='open'`, [schedule.installation_id])).rowCount;
      if (open) {
        // The current review runs on; the next one waits for its turn after it.
        await db.query(`UPDATE access_review_schedules SET next_start_at=${next} WHERE id=$1`, [schedule.id]);
        return true;
      }
      const count = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM organization_assignments
        WHERE installation_id=$1 AND ended_at IS NULL`, [schedule.installation_id])).rows[0]!.count;
      if (count <= maxItems) {
        const id = randomUUID();
        await db.query(`INSERT INTO access_reviews(id,installation_id,organization_id,title,on_missed,due_at,created_by,schedule_id)
          VALUES($1,$2,$3,$4,$5,clock_timestamp()+make_interval(days => $6),$7,$8)`,
        [id, schedule.installation_id, schedule.organization_id, schedule.title, schedule.on_missed, schedule.due_in_days, schedule.created_by, schedule.id]);
        await db.query(`INSERT INTO access_review_items(review_id,assignment_id,term_id,capability)
          SELECT $1,id,term_id,capability FROM organization_assignments WHERE installation_id=$2 AND ended_at IS NULL`, [id, schedule.installation_id]);
      }
      await db.query(`UPDATE access_review_schedules SET next_start_at=${next} WHERE id=$1`, [schedule.id]);
      return true;
    });
  }

  /** One pass: close what is overdue first, so a schedule can start the next review at once. */
  async runOnce(): Promise<{ closed: number; started: number }> {
    let closed = 0, started = 0;
    while (closed < batch && await this.closeOneOverdue()) closed++;
    while (started < batch && await this.startOneDue()) started++;
    return { closed, started };
  }

  start(intervalMs = 5 * minute): void {
    const run = () => { this.runOnce().catch(() => { /* The next pass retries; nothing is half done. */ }); };
    setTimeout(run, 30_000).unref();
    setInterval(run, intervalMs).unref();
  }
}
