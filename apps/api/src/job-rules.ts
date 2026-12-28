import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore, isCapability } from './organization-assignments.js';
import { validId } from './organizations.js';
import { endingSoon } from './rule-renewals.js';

/** JOB-001. An organization's owners and administrators record each member's
 * job; an installation's administrators add onboarding rules by job. A rule
 * opens a stay in one of the installation's groups and gives group reasons
 * for its capabilities, each lasting the rule's days. Everything a rule adds
 * is recorded as its effect, so a job change, a cleared job or a retired rule
 * ends exactly that, and the remaining rules for the current job are applied
 * again. */
export const jobRulesContract = 'accesslobby.job-rules.v0.1' as const;
const maxMembersPerRule = 500;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const keysWithin = (body: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every(key => key in body) && Object.keys(body).every(key => required.includes(key) || optional.includes(key));
function job(value: unknown) {
  if (typeof value !== 'string') return null;
  const label = value.trim().replace(/\s+/g, ' ');
  return label.length >= 2 && label.length <= 60 && !/[\u0000-\u001f\u007f]/.test(label) ? { label, key: label.toLowerCase() } : null;
}
const instant = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
function jobInput(value: unknown) {
  const body = object(value);
  if (!body || !keysWithin(body, ['job'], ['seenAt']) || ('seenAt' in body && !instant(body.seenAt))) return fail(400, 'invalid_member_job');
  return { job: body.job === null ? null : job(body.job) ?? fail(400, 'invalid_member_job'), seenAt: body.seenAt as string | undefined };
}
function ruleInput(value: unknown) {
  const body = object(value);
  const label = job(body?.job);
  const caps = Array.isArray(body?.capabilities) ? body.capabilities as unknown[] : [];
  if (!body || !keysWithin(body, ['job', 'groupId', 'capabilities', 'days'], ['renews']) || !label || !validId(body.groupId) ||
      ('renews' in body && typeof body.renews !== 'boolean') ||
      caps.length < 1 || caps.length > 6 || !caps.every(isCapability) || new Set(caps).size !== caps.length ||
      !Number.isInteger(body.days) || (body.days as number) < 1 || (body.days as number) > 400) return fail(400, 'invalid_job_rule');
  return { key: label.key, groupId: (body.groupId as string).toLowerCase(), capabilities: [...caps as string[]].sort(), days: body.days as number,
    renews: body.renews === true };
}

type Rule = { id: string; installation_id: string; organization_id: string; group_id: string; capabilities: string[]; days: number };

export class JobRuleStore extends OrganizationAssignmentStore {
  /** Add what one rule gives one period, where it is missing. */
  private async apply(db: PoolClient, rule: Rule, termId: string, actor: string) {
    let stay = (await db.query<{ id: string }>(`SELECT id FROM assignment_group_members WHERE group_id=$1 AND term_id=$2 AND ended_at IS NULL FOR UPDATE`,
      [rule.group_id, termId])).rows[0]?.id;
    if (!stay) {
      stay = randomUUID();
      await db.query(`INSERT INTO assignment_group_members(id,group_id,installation_id,organization_id,term_id,added_by) VALUES($1,$2,$3,$4,$5,$6)`,
        [stay, rule.group_id, rule.installation_id, rule.organization_id, termId, actor]);
      await db.query('INSERT INTO organization_job_rule_effects(rule_id,term_id,group_member_id) VALUES($1,$2,$3)', [rule.id, termId, stay]);
      await db.query('UPDATE assignment_groups SET revision=revision+1 WHERE id=$1', [rule.group_id]);
    }
    for (const capability of rule.capabilities) {
      const held = await db.query(`SELECT 1 FROM organization_assignments WHERE installation_id=$1 AND term_id=$2 AND capability=$3
        AND group_member_id=$4 AND ended_at IS NULL AND expires_at>clock_timestamp()`, [rule.installation_id, termId, capability, stay]);
      if (held.rowCount) continue;
      const id = randomUUID();
      await db.query(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,group_member_id,expires_at,created_by)
        VALUES($1,$2,$3,$4,$5,'group',$6,clock_timestamp()+make_interval(days => $7),$8)`,
      [id, rule.installation_id, rule.organization_id, termId, capability, stay, rule.days, actor]);
      await db.query('INSERT INTO organization_job_rule_effects(rule_id,term_id,assignment_id) VALUES($1,$2,$3)', [rule.id, termId, id]);
    }
  }

  /** End what the given rules (or all rules) added for a period, then apply the rules that still match its job. */
  private async withdraw(db: PoolClient, termId: string, actor: string, ruleId?: string) {
    await db.query(`UPDATE organization_assignments a SET ended_at=clock_timestamp(),ended_by=$3,end_reason='ended'
      FROM organization_job_rule_effects e WHERE e.assignment_id=a.id AND e.term_id=$1 AND ($2::uuid IS NULL OR e.rule_id=$2) AND a.ended_at IS NULL`,
    [termId, ruleId ?? null, actor]);
    await db.query(`UPDATE assignment_group_members g SET ended_at=clock_timestamp(),ended_by=$3,end_reason='removed'
      FROM organization_job_rule_effects e WHERE e.group_member_id=g.id AND e.term_id=$1 AND ($2::uuid IS NULL OR e.rule_id=$2) AND g.ended_at IS NULL`,
    [termId, ruleId ?? null, actor]);
    const current = (await db.query<{ job_key: string; organization_id: string }>(
      'SELECT job_key,organization_id FROM organization_member_jobs WHERE term_id=$1 AND ended_at IS NULL', [termId])).rows[0];
    if (current) for (const rule of await this.rulesFor(db, current.organization_id, current.job_key)) await this.apply(db, rule, termId, actor);
  }

  private async rulesFor(db: PoolClient, organizationId: string, jobKey: string) {
    return (await db.query<Rule>(`SELECT r.id,r.installation_id,r.organization_id,r.group_id,r.capabilities,r.days FROM organization_job_rules r
      JOIN organization_installations i ON i.id=r.installation_id AND i.state='confirmed'
      WHERE r.organization_id=$1 AND r.job_key=$2 AND r.ended_at IS NULL ORDER BY r.created_at,r.id`, [organizationId, jobKey])).rows;
  }

  /** Set, change or clear (job: null) a member's job. Owners and administrators only.
   * With seenAt (the asOf of the list the person was looking at), a job that
   * changed after it is not overwritten. */
  async setJob(actor: string, organizationId: string, personId: string, value: unknown, auth?: AuthenticatedSubject) {
    const { job: input, seenAt } = jobInput(value);
    if (!validId(organizationId) || !validId(personId)) return fail(404, 'member_not_found');
    return this.transaction(actor, auth, async db => {
      const active = await db.query("SELECT 1 FROM organizations WHERE id=$1 AND status='active' FOR SHARE", [organizationId]);
      if (!active.rowCount || !await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor)) {
        return fail(404, 'organization_not_found');
      }
      await limitToOrganization(db, organizationId);
      const term = (await db.query<{ id: string }>(`SELECT p.id FROM organization_membership_periods p
        JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
        WHERE p.organization_id=$1 AND p.person_id=$2 AND p.ended_at IS NULL FOR SHARE OF p, m`, [organizationId, personId])).rows[0];
      if (!term) return fail(404, 'member_not_found');
      const current = (await db.query<{ id: string; job: string }>('SELECT id,job FROM organization_member_jobs WHERE term_id=$1 AND ended_at IS NULL FOR UPDATE',
        [term.id])).rows[0];
      if ((current?.job ?? null) === (input?.label ?? null)) {
        return { contract: jobRulesContract, personId: personId.toLowerCase(), termId: term.id, job: current?.job ?? null, changed: false };
      }
      // Read after the lock above, so a change that was still being saved counts too.
      if (seenAt && (await db.query('SELECT 1 FROM organization_member_jobs WHERE term_id=$1 AND greatest(started_at,ended_at)>$2 LIMIT 1',
        [term.id, seenAt])).rowCount) return fail(409, 'stale_member_job');
      if (current) {
        await db.query(`UPDATE organization_member_jobs SET ended_at=clock_timestamp(),ended_by=$2,end_reason=$3 WHERE id=$1`,
          [current.id, actor, input ? 'changed' : 'cleared']);
      }
      if (input) {
        await db.query(`INSERT INTO organization_member_jobs(id,organization_id,term_id,job,job_key,set_by) VALUES($1,$2,$3,$4,$5,$6)`,
          [randomUUID(), organizationId, term.id, input.label, input.key, actor]);
      }
      await this.withdraw(db, term.id, actor);
      return { contract: jobRulesContract, personId: personId.toLowerCase(), termId: term.id, job: input?.label ?? null, changed: true };
    });
  }

  /** Add a rule to an installation and apply it at once to every member who has that job. */
  async addRule(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = ruleInput(value);
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const group = await db.query('SELECT 1 FROM assignment_groups WHERE id=$1 AND installation_id=$2 FOR UPDATE', [input.groupId, installation.id]);
      if (!group.rowCount) return fail(404, 'group_not_found');
      await this.notUnitGroup(db, input.groupId);
      const terms = (await db.query<{ term_id: string }>(`SELECT j.term_id FROM organization_member_jobs j
        JOIN organization_membership_periods p ON p.id=j.term_id AND p.ended_at IS NULL
        WHERE j.organization_id=$1 AND j.job_key=$2 AND j.ended_at IS NULL ORDER BY j.term_id`, [installation.organization_id, input.key])).rows;
      if (terms.length > maxMembersPerRule) return fail(409, 'job_rule_too_large');
      const rule: Rule = { id: randomUUID(), installation_id: installation.id, organization_id: installation.organization_id, group_id: input.groupId,
        capabilities: input.capabilities, days: input.days };
      try {
        await db.query(`INSERT INTO organization_job_rules(id,installation_id,organization_id,job_key,group_id,capabilities,days,created_by,renews)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [rule.id, rule.installation_id, rule.organization_id, input.key, rule.group_id, rule.capabilities, rule.days, actor,
          input.renews]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'job_rule_exists');
        throw error;
      }
      for (const { term_id } of terms) await this.apply(db, rule, term_id, actor);
      return { contract: jobRulesContract, rule: { id: rule.id, job: input.key, groupId: rule.group_id, capabilities: rule.capabilities, days: rule.days, renews: input.renews },
        appliedTo: terms.length, changed: true };
    });
  }

  /** Retire a rule: end what it added, then apply the job's other rules again. */
  async retireRule(actor: string, installationId: string, ruleId: string, auth?: AuthenticatedSubject) {
    if (!validId(ruleId)) return fail(404, 'job_rule_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const rule = (await db.query<{ ended_at: Date | null }>('SELECT ended_at FROM organization_job_rules WHERE id=$1 AND installation_id=$2 FOR UPDATE',
        [ruleId, installation.id])).rows[0];
      if (!rule) return fail(404, 'job_rule_not_found');
      if (rule.ended_at) return { contract: jobRulesContract, id: ruleId, changed: false };
      await db.query(`UPDATE organization_job_rules SET ended_at=clock_timestamp(),ended_by=$2,end_reason='retired' WHERE id=$1`, [ruleId, actor]);
      const terms = (await db.query<{ term_id: string }>('SELECT DISTINCT term_id FROM organization_job_rule_effects WHERE rule_id=$1 ORDER BY term_id',
        [ruleId])).rows;
      for (const { term_id } of terms) await this.withdraw(db, term_id, actor, ruleId);
      return { contract: jobRulesContract, id: ruleId, changed: true };
    });
  }

  async listRules(actor: string, installationId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const rules = (await db.query<{ id: string; job_key: string; group_id: string; capabilities: string[]; days: number; renews: boolean; created_at: Date;
        members: number }>(
        `SELECT r.id,r.job_key,r.group_id,r.capabilities,r.days,r.renews,r.created_at,
          (SELECT count(*)::int FROM organization_member_jobs j JOIN organization_membership_periods p ON p.id=j.term_id AND p.ended_at IS NULL
            WHERE j.organization_id=r.organization_id AND j.job_key=r.job_key AND j.ended_at IS NULL) AS members
          FROM organization_job_rules r WHERE r.installation_id=$1 AND r.ended_at IS NULL ORDER BY r.job_key,r.created_at,r.id LIMIT 200`,
      [installation.id])).rows;
      // RENEW-001: whose access from each rule ends within two weeks, so a manager can renew it in time.
      const soon = await endingSoon(db, 'job', rules);
      return { contract: jobRulesContract, installationId: installation.id, rules: rules.map(r => ({ id: r.id, job: r.job_key, groupId: r.group_id,
        capabilities: r.capabilities, days: r.days, renews: r.renews, createdAt: r.created_at.toISOString(), members: r.members,
        endingSoon: soon.get(r.id)!.people, firstEnd: soon.get(r.id)!.firstEnd })) };
    });
  }

  /** Current jobs in an organization, for its owners and administrators. */
  async listJobs(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    return this.transaction(actor, auth, async db => {
      if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor)) return fail(404, 'organization_not_found');
      await limitToOrganization(db, organizationId);
      // The database's own clock, read before the list: setJob compares it with the times the database wrote.
      const asOf = (await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now.toISOString();
      const rows = (await db.query<{ person_id: string; term_id: string; job: string; started_at: Date }>(`SELECT p.person_id,j.term_id,j.job,j.started_at
        FROM organization_member_jobs j JOIN organization_membership_periods p ON p.id=j.term_id AND p.ended_at IS NULL
        WHERE j.organization_id=$1 AND j.ended_at IS NULL ORDER BY lower(j.job),p.person_id LIMIT 500`, [organizationId])).rows;
      return { contract: jobRulesContract, organizationId: organizationId.toLowerCase(), asOf,
        jobs: rows.map(row => ({ personId: row.person_id, termId: row.term_id, job: row.job, since: row.started_at.toISOString() })) };
    });
  }
}
