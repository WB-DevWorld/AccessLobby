import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError } from './applications.js';
import { OrganizationAssignmentStore } from './organization-assignments.js';
import { validId } from './organizations.js';

/** RENEW-001. Access from a job rule (JOB-001) or a unit rule (UNIT-002)
 * lasts the rule's days. Before it ends, the rule's managers see how many
 * people it reaches soon, and can renew it by hand; a rule set to renew does
 * so by itself while the person still matches it. A renewal ends the current
 * reason and starts the same reason again with a later end, recorded in
 * organization_rule_renewals (082). Nothing else about the access changes. */
export const ruleRenewalsContract = 'accesslobby.rule-renewals.v0.1' as const;
export type RuleKind = 'job' | 'unit';
/** How far ahead "ends soon" looks, and when a renewing rule acts. */
export const endingSoonDays = 14;
export const renewAheadDays = 7;
const batch = 200;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

type RuleRow = { id: string; installation_id: string; organization_id: string; group_id: string; capabilities: string[]; days: number;
  created_by: string };
type Current = { id: string; term_id: string; capability: string; group_member_id: string; expires_at: Date };

const ruleTable = (kind: RuleKind) => kind === 'job' ? 'organization_job_rules' : 'organization_unit_app_rules';

/** Current reasons that this rule gave: group reasons in the rule's group, for its capabilities, on an open stay.
 * For job rules only reasons the rule recorded as its effects count, because other rules can share a group. */
function currentReasonsSql(kind: RuleKind) {
  return `SELECT a.id,a.term_id,a.capability,a.group_member_id,a.expires_at FROM organization_assignments a
    JOIN assignment_group_members g ON g.id=a.group_member_id AND g.ended_at IS NULL
    JOIN organization_membership_periods p ON p.id=a.term_id AND p.ended_at IS NULL
    ${kind === 'job' ? 'JOIN organization_job_rule_effects e ON e.assignment_id=a.id AND e.rule_id=$1' : ''}
    WHERE g.group_id=$2 AND a.source_kind='group' AND a.ended_at IS NULL AND a.capability=ANY($3::text[])${kind === 'unit' ? ' AND $1::uuid IS NOT NULL' : ''}`;
}

/** Counts for a list of rules: how many people's access from each ends within endingSoonDays, and the first end. */
export async function endingSoon(db: PoolClient, kind: RuleKind, rules: readonly { id: string; group_id: string; capabilities: string[] }[]) {
  const result = new Map<string, { people: number; firstEnd: string | null }>();
  for (const rule of rules) {
    const row = (await db.query<{ people: number; first_end: Date | null }>(
      `SELECT count(DISTINCT r.term_id)::int AS people,min(r.expires_at) AS first_end FROM (${currentReasonsSql(kind)}) r
        WHERE r.expires_at<=clock_timestamp()+make_interval(days => $4)`, [rule.id, rule.group_id, rule.capabilities, endingSoonDays])).rows[0];
    result.set(rule.id, { people: row?.people ?? 0, firstEnd: row?.first_end ? row.first_end.toISOString() : null });
  }
  return result;
}

/** Replace each given reason with the same reason ending the rule's days after `from` (or after now, if that is later).
 * `from` null: from now. `renewedBy` empty: the rule renewed it by itself. */
async function replace(db: PoolClient, kind: RuleKind, rule: RuleRow, reasons: readonly Current[], from: (reason: Current) => Date | null,
  renewedBy: string | null) {
  for (const reason of reasons) {
    await db.query(`UPDATE organization_assignments SET ended_at=clock_timestamp(),ended_by=$2,end_reason='ended' WHERE id=$1 AND ended_at IS NULL`,
      [reason.id, renewedBy]);
    const id = randomUUID();
    await db.query(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,group_member_id,expires_at,created_by)
      VALUES($1,$2,$3,$4,$5,'group',$6,greatest(coalesce($8::timestamptz,clock_timestamp()),clock_timestamp())+make_interval(days => $9),$7)`,
    [id, rule.installation_id, rule.organization_id, reason.term_id, reason.capability, reason.group_member_id, renewedBy ?? rule.created_by,
      from(reason), rule.days]);
    if (kind === 'job') await db.query('INSERT INTO organization_job_rule_effects(rule_id,term_id,assignment_id) VALUES($1,$2,$3)', [rule.id, reason.term_id, id]);
    await db.query(`INSERT INTO organization_rule_renewals(id,rule_kind,rule_id,installation_id,previous_assignment_id,assignment_id,renewed_by)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [randomUUID(), kind, rule.id, rule.installation_id, reason.id, id, renewedBy]);
  }
}

export class RuleRenewalStore extends OrganizationAssignmentStore {
  /** Renew by hand: everything the rule gives now lasts the rule's days from today (a later end stays as it is). */
  async renewJobRule(actor: string, installationId: string, ruleId: string, auth?: AuthenticatedSubject) {
    if (!validId(ruleId)) return fail(404, 'job_rule_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const rule = (await db.query<RuleRow>(`SELECT id,installation_id,organization_id,group_id,capabilities,days,created_by FROM organization_job_rules
        WHERE id=$1 AND installation_id=$2 AND ended_at IS NULL FOR UPDATE`, [ruleId, installation.id])).rows[0];
      if (!rule) return fail(404, 'job_rule_not_found');
      return this.renewNow(db, 'job', rule, actor);
    });
  }

  async renewUnitRule(actor: string, organizationId: string, unitId: string, ruleId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId) || !validId(unitId) || !validId(ruleId)) return fail(404, 'unit_app_rule_not_found');
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ installation_id: string }>(`SELECT installation_id FROM organization_unit_app_rules
        WHERE id=$1 AND unit_id=$2 AND organization_id=$3 AND ended_at IS NULL`, [ruleId, unitId, organizationId])).rows[0];
      if (!found) return fail(404, 'unit_app_rule_not_found');
      await this.installation(db, found.installation_id, actor);
      const rule = (await db.query<RuleRow>(`SELECT id,installation_id,organization_id,group_id,capabilities,days,created_by FROM organization_unit_app_rules
        WHERE id=$1 AND ended_at IS NULL FOR UPDATE`, [ruleId])).rows[0];
      if (!rule) return fail(404, 'unit_app_rule_not_found');
      return this.renewNow(db, 'unit', rule, actor);
    });
  }

  private async renewNow(db: PoolClient, kind: RuleKind, rule: RuleRow, actor: string) {
    const reasons = (await db.query<Current>(`${currentReasonsSql(kind)}
      AND a.expires_at<clock_timestamp()+make_interval(days => $4) ORDER BY a.term_id,a.capability FOR UPDATE OF a`,
    [rule.id, rule.group_id, rule.capabilities, rule.days])).rows;
    await replace(db, kind, rule, reasons, () => null, actor);
    return { contract: ruleRenewalsContract, kind, ruleId: rule.id, renewed: reasons.length,
      people: new Set(reasons.map(reason => reason.term_id)).size, changed: reasons.length > 0 };
  }
}

/** Renewing rules act by themselves, every few minutes, a week before their access would end. Each rule is its own
 * short transaction, and a rule another API instance holds is skipped (SKIP LOCKED). */
export class RuleRenewalScheduler {
  constructor(private readonly pool: Pool) {}

  private async renewOne(kind: RuleKind, after: string | null): Promise<string | null> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const rule = (await db.query<RuleRow>(`SELECT r.id,r.installation_id,r.organization_id,r.group_id,r.capabilities,r.days,r.created_by
        FROM ${ruleTable(kind)} r JOIN organization_installations i ON i.id=r.installation_id AND i.state='confirmed'
        WHERE r.renews AND r.ended_at IS NULL AND ($1::uuid IS NULL OR r.id>$1) ORDER BY r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`, [after])).rows[0];
      if (!rule) { await db.query('COMMIT'); return null; }
      const reasons = (await db.query<Current>(`${currentReasonsSql(kind)}
        AND a.expires_at<=clock_timestamp()+make_interval(days => $4) ORDER BY a.expires_at,a.id LIMIT ${batch} FOR UPDATE OF a SKIP LOCKED`,
      [rule.id, rule.group_id, rule.capabilities, renewAheadDays])).rows;
      // From the old end, so a renewing rule never shortens access; from now if the old end has passed.
      await replace(db, kind, rule, reasons, reason => reason.expires_at, null);
      await db.query('COMMIT');
      return rule.id;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** One pass over every renewing rule. Returns how many rules it looked at. */
  async runOnce(): Promise<number> {
    let seen = 0;
    for (const kind of ['job', 'unit'] as const) {
      for (let after: string | null = null; ;) {
        const id: string | null = await this.renewOne(kind, after);
        if (!id) break;
        after = id; seen++;
      }
    }
    return seen;
  }

  start() {
    // A failed rule rolled back alone; the next pass retries it.
    const run = () => { this.runOnce().catch(() => {}); };
    setTimeout(run, 45_000).unref();
    setInterval(run, 5 * 60_000).unref();
  }
}
