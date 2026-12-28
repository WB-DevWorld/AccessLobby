import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore, isCapability } from './organization-assignments.js';
import { validId } from './organizations.js';
import { endingSoon } from './rule-renewals.js';

/** UNIT-002. An organization's owners and administrators give one of its
 * installed apps to everyone directly in a branch, department or team. Each
 * rule owns a group of that installation; the database (067) keeps the group
 * in step with the unit, so this store only adds, retires and lists rules. */
export const unitAppRulesContract = 'accesslobby.unit-app-rules.v0.1' as const;
const maxPeoplePerRule = 500;
const labelLength = 64;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

function ruleInput(value: unknown) {
  const body = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const keys = ['installationId', 'capabilities', 'days'];
  const caps = Array.isArray(body?.capabilities) ? body.capabilities as unknown[] : [];
  if (!body || !keys.every(key => key in body) || Object.keys(body).some(key => !keys.includes(key) && key !== 'renews') || !validId(body.installationId) ||
      ('renews' in body && typeof body.renews !== 'boolean') ||
      caps.length < 1 || !caps.every(isCapability) || new Set(caps).size !== caps.length ||
      !Number.isInteger(body.days) || (body.days as number) < 1 || (body.days as number) > 400) return fail(400, 'invalid_unit_app_rule');
  return { installationId: body.installationId.toLowerCase(), capabilities: [...caps as string[]].sort(), days: body.days as number,
    renews: body.renews === true };
}

export class UnitAppRuleStore extends OrganizationAssignmentStore {
  /** The unit's open rules, and the installed apps a rule could give. */
  async listForUnit(actor: string, organizationId: string, unitId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId) || !validId(unitId)) return fail(404, 'unit_not_found');
    return this.transaction(actor, auth, async db => {
      if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor)) return fail(404, 'organization_not_found');
      await limitToOrganization(db, organizationId);
      const unit = await db.query('SELECT 1 FROM organization_units WHERE id=$1 AND organization_id=$2 AND closed_at IS NULL', [unitId, organizationId]);
      if (!unit.rowCount) return fail(404, 'unit_not_found');
      const rows = (await db.query<{ installation_id: string; name: string; id: string | null; group_id: string | null; capabilities: string[]; days: number;
        renews: boolean; created_at: Date }>(
        `SELECT i.id AS installation_id,a.name,r.id,r.group_id,r.capabilities,r.days,r.renews,r.created_at FROM organization_installations i
          JOIN applications a ON a.id=i.application_id
          LEFT JOIN organization_unit_app_rules r ON r.installation_id=i.id AND r.unit_id=$2 AND r.ended_at IS NULL
          WHERE i.organization_id=$1 AND i.state='confirmed' ORDER BY lower(a.name),i.id LIMIT 100`, [organizationId, unitId])).rows;
      // RENEW-001: whose access from each rule ends within two weeks.
      const soon = await endingSoon(db, 'unit', rows.flatMap(row => row.id && row.group_id ? [{ id: row.id, group_id: row.group_id, capabilities: row.capabilities }] : []));
      return { contract: unitAppRulesContract, organizationId: organizationId.toLowerCase(), unitId: unitId.toLowerCase(),
        rules: rows.flatMap(row => row.id ? [{ id: row.id, installationId: row.installation_id, applicationName: row.name,
          capabilities: row.capabilities, days: row.days, renews: row.renews, createdAt: row.created_at.toISOString(),
          endingSoon: soon.get(row.id)?.people ?? 0, firstEnd: soon.get(row.id)?.firstEnd ?? null }] : []),
        available: rows.flatMap(row => row.id ? [] : [{ installationId: row.installation_id, applicationName: row.name }]) };
    });
  }

  /** Give the app to everyone in the unit now, and to everyone who joins it later. */
  async addToUnit(actor: string, organizationId: string, unitId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = ruleInput(value);
    if (!validId(organizationId) || !validId(unitId)) return fail(404, 'unit_not_found');
    return this.transaction(actor, auth, async db => {
      // Holds the organization row FOR SHARE, so no unit can change until commit.
      const installation = await this.installation(db, input.installationId, actor);
      if (installation.organization_id !== organizationId.toLowerCase()) return fail(404, 'installation_not_found');
      const unit = (await db.query<{ name: string; people: number }>(`SELECT u.name,
          (SELECT count(*)::int FROM organization_unit_members m WHERE m.unit_id=u.id AND m.ended_at IS NULL) AS people
        FROM organization_units u WHERE u.id=$1 AND u.organization_id=$2 AND u.closed_at IS NULL`, [unitId, installation.organization_id])).rows[0];
      if (!unit) return fail(404, 'unit_not_found');
      if (unit.people > maxPeoplePerRule) return fail(409, 'unit_app_rule_too_large');
      const id = randomUUID();
      try {
        const groupId = await this.unitGroup(db, installation.id, installation.organization_id, unitId, unit.name, actor);
        await db.query(`INSERT INTO organization_unit_app_rules(id,installation_id,organization_id,unit_id,group_id,capabilities,days,created_by,renews)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, installation.id, installation.organization_id, unitId, groupId, input.capabilities, input.days, actor,
          input.renews]);
      } catch (error) {
        // Only one open rule for each app and unit; a repeated or simultaneous submission lands here.
        if ((error as { code?: string }).code === '23505') return fail(409, 'unit_app_rule_exists');
        throw error;
      }
      return { contract: unitAppRulesContract, organizationId: installation.organization_id, unitId: unitId.toLowerCase(), id,
        appliedTo: unit.people, changed: true };
    });
  }

  /** Stop giving the app to the unit. What it gave ends now; access given another way stays. */
  async retireFromUnit(actor: string, organizationId: string, unitId: string, ruleId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId) || !validId(unitId) || !validId(ruleId)) return fail(404, 'unit_app_rule_not_found');
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ installation_id: string }>(
        'SELECT installation_id FROM organization_unit_app_rules WHERE id=$1 AND unit_id=$2 AND organization_id=$3', [ruleId, unitId, organizationId])).rows[0];
      if (!found) return fail(404, 'unit_app_rule_not_found');
      await this.installation(db, found.installation_id, actor);
      const ended = await db.query(`UPDATE organization_unit_app_rules SET ended_at=clock_timestamp(),ended_by=$2,end_reason='retired'
        WHERE id=$1 AND ended_at IS NULL`, [ruleId, actor]);
      return { contract: unitAppRulesContract, organizationId: organizationId.toLowerCase(), unitId: unitId.toLowerCase(), id: ruleId.toLowerCase(),
        changed: ended.rowCount === 1 };
    });
  }

  /** The unit's own group in this installation: the one an earlier rule used, or a new one named after the unit. */
  private async unitGroup(db: PoolClient, installationId: string, organizationId: string,
    unitId: string, unitName: string, actor: string): Promise<string> {
    const earlier = (await db.query<{ group_id: string }>(
      'SELECT group_id FROM organization_unit_app_rules WHERE installation_id=$1 AND unit_id=$2 LIMIT 1', [installationId, unitId])).rows[0];
    if (earlier) return earlier.group_id;
    const base = [...unitName].slice(0, labelLength).join('').trim();
    const taken = new Set((await db.query<{ label: string }>('SELECT lower(label) AS label FROM assignment_groups WHERE installation_id=$1',
      [installationId])).rows.map(row => row.label));
    let label = base;
    for (let copy = 2; taken.has(label.toLowerCase()); copy++) label = `${base} (${copy})`;
    const id = randomUUID();
    await db.query('INSERT INTO assignment_groups(id,installation_id,organization_id,label,created_by) VALUES($1,$2,$3,$4,$5)',
      [id, installationId, organizationId, label, actor]);
    return id;
  }
}
