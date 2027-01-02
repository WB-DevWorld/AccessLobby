import type { Pool, PoolClient } from 'pg';

/**
 * OWN-006. Every organization has at least two owners; it may start with one
 * and has 90 days to name the second. The database (migration 103) keeps
 * `organizations.owners_due_at`. An organization that still has one owner
 * after that date is frozen: nothing can be done in it, except inviting
 * people, joining and making somebody owner. A second owner lifts it at once.
 *
 * A freeze is `status = 'suspended'`, which every reader already honours
 * (ORG-003), with `owners_frozen_at` beside it. So the organization's own apps
 * keep running for the people who use them, and nothing is deleted.
 */
export const ownersPolicy = Object.freeze({
  owners: 2,
  /** For a new organization, and for those that existed when the rule came. Also in migration 103. */
  firstDays: 90,
  /** After dropping back to one owner, or after an operator lifts a suspension. Also in migration 103. */
  againDays: 30,
});

/** SQL: the date by which organization `o` must have a second owner, or null when it has one.
 * Suspending an account does not touch its organizations, so for that case the date follows from the account's own change. */
export const secondOwnerDueSql = `(CASE WHEN organization_working_owners(o.id)<${ownersPolicy.owners} THEN COALESCE(o.owners_due_at,
  (SELECT greatest(o.created_at+interval '${ownersPolicy.firstDays} days',max(w.updated_at)+interval '${ownersPolicy.againDays} days')
    FROM organization_memberships m JOIN persons w ON w.id=m.person_id
    WHERE m.organization_id=o.id AND m.status='active' AND m.role='owner' AND w.status<>'active')) END)`;

/** Null when the organization has enough owners. */
export async function secondOwnerDue(db: PoolClient, organizationId: string): Promise<{ owners: number; dueAt: Date } | null> {
  const row = (await db.query<{ owners: number; due: Date | null }>(
    `SELECT organization_working_owners(o.id) AS owners,${secondOwnerDueSql} AS due FROM organizations o WHERE o.id=$1`, [organizationId])).rows[0];
  return row?.due ? { owners: row.owners, dueAt: row.due } : null;
}

/** ORG-003: nobody can be named while an operator has suspended an organization, so afterwards it gets time again. */
export async function ownersTimeAfterSuspension(db: PoolClient, organizationId: string): Promise<void> {
  await db.query(`UPDATE organizations SET owners_due_at=greatest(owners_due_at,clock_timestamp()+make_interval(days=>$2))
    WHERE id=$1 AND owners_due_at IS NOT NULL AND owners_frozen_at IS NULL`, [organizationId, ownersPolicy.againDays]);
}

const minute = 60_000, batch = 200;
/** Freezes organizations whose date has passed, and lifts a freeze that an owner's returning account ended.
 * Each is its own short transaction; running on every API instance is safe. */
export class OwnerFreezeScheduler {
  constructor(private readonly pool: Pool) {}

  private async each(candidates: string, change: string): Promise<number> {
    let changed = 0;
    for (const { id } of (await this.pool.query<{ id: string }>(`SELECT o.id FROM organizations o WHERE ${candidates} ORDER BY o.id LIMIT ${batch}`)).rows) {
      const db = await this.pool.connect();
      try {
        await db.query('BEGIN');
        // With the organization locked no owner can come or go; only then is it looked at again.
        if ((await db.query('SELECT 1 FROM organizations WHERE id=$1 FOR UPDATE SKIP LOCKED', [id])).rowCount &&
            (await db.query(`SELECT 1 FROM organizations o WHERE o.id=$1 AND ${candidates}`, [id])).rowCount) {
          await db.query(change, [id]);
          changed += 1;
        }
        await db.query('COMMIT');
      } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
      finally { db.release(); }
    }
    return changed;
  }

  async runOnce(): Promise<{ lifted: number; frozen: number }> {
    const lifted = await this.each(`o.owners_frozen_at IS NOT NULL AND organization_working_owners(o.id)>=${ownersPolicy.owners}`, 'SELECT lift_owner_freeze($1)');
    const frozen = await this.each(`o.status='active' AND ${secondOwnerDueSql}<=clock_timestamp()`,
      "UPDATE organizations SET status='suspended',owners_frozen_at=clock_timestamp() WHERE id=$1");
    return { lifted, frozen };
  }

  start(intervalMs = 5 * minute): void {
    const run = () => { this.runOnce().catch(() => { /* The next pass retries; nothing is half done. */ }); };
    setTimeout(run, 45_000).unref();
    setInterval(run, intervalMs).unref();
  }
}
