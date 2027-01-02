import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { OrganizationError, validId, type OrganizationRole, type OrganizationStore } from './organizations.js';

/** UNIT-001. Branches, departments and teams of one organization. Every active
 * member can see them; owners and administrators arrange them. A unit, or
 * leading one, gives no organization role and no app access by itself;
 * a rule (UNIT-002) can give an installed app to everyone in one. Every change
 * holds the organization row FOR UPDATE, so checks on the tree cannot race. */
export const organizationUnitsContract = 'accesslobby.organization-units.v0.1' as const;
export const unitKinds = ['branch', 'department', 'team'] as const;
export type UnitKind = typeof unitKinds[number];
export const unitLimit = 200;
export const unitDepthLimit = 6;
export const unitBatchLimit = 25;
const pageSize = 25;

const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const exactly = (body: Record<string, unknown> | null, keys: string[]): body is Record<string, unknown> =>
  !!body && keys.every(key => key in body) && Object.keys(body).every(key => keys.includes(key));
const isKind = (value: unknown): value is UnitKind => typeof value === 'string' && (unitKinds as readonly string[]).includes(value);
const isRevision = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,17}$/.test(value);
// Control characters, line separators and direction overrides can hide or reorder a name.
const unsafe = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

function unitName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  return [...name].length < 2 || [...name].length > 80 || unsafe.test(name) ? fail(400, 'invalid_unit_name') : name;
}
function parent(value: unknown): string | null {
  if (value === null) return null;
  return validId(value) ? value.toLowerCase() : fail(400, 'invalid_unit');
}
function createInput(value: unknown) {
  const body = object(value);
  if (!exactly(body, ['kind', 'name', 'parentId']) || !isKind(body.kind)) return fail(400, 'invalid_unit');
  return { kind: body.kind, name: unitName(body.name), parentId: parent(body.parentId) };
}
function updateInput(value: unknown) {
  const body = object(value);
  if (!exactly(body, ['name', 'parentId', 'expectedRevision']) || !isRevision(body.expectedRevision)) return fail(400, 'invalid_unit');
  return { name: unitName(body.name), parentId: parent(body.parentId), expected: body.expectedRevision };
}
function memberInput(value: unknown) {
  const body = object(value);
  if (!exactly(body, ['change', 'personIds']) || !['add', 'remove', 'set_lead', 'clear_lead'].includes(String(body.change)) ||
      typeof body.change !== 'string' || !Array.isArray(body.personIds) || !body.personIds.length ||
      body.personIds.length > unitBatchLimit || !body.personIds.every(validId)) return fail(400, 'invalid_unit_members');
  const personIds = (body.personIds as string[]).map(id => id.toLowerCase()).sort();
  if (new Set(personIds).size !== personIds.length) return fail(400, 'invalid_unit_members');
  return { change: body.change as 'add' | 'remove' | 'set_lead' | 'clear_lead', personIds };
}
function peopleQuery(value: unknown) {
  const query = object(value ?? {});
  if (!query || Object.keys(query).some(key => !['list', 'after', 'personIdPrefix', 'name'].includes(key)) ||
      Object.values(query).some(item => typeof item !== 'string')) return fail(400, 'invalid_unit_query');
  const list = query.list ?? 'members', after = query.after ?? null, prefix = String(query.personIdPrefix ?? '').toLowerCase() || null;
  const name = String(query.name ?? '').trim() || null;
  if (name && ([...name].length > 80 || /[\u0000-\u001f\u007f]/.test(name))) return fail(400, 'invalid_unit_query');
  if (list !== 'members' && list !== 'candidates' || after !== null && !validId(after) ||
      prefix !== null && !(/^[0-9a-f-]{4,36}$/.test(prefix) && [...prefix].every((c, i) => [8, 13, 18, 23].includes(i) === (c === '-')))) {
    return fail(400, 'invalid_unit_query');
  }
  return { list: list as 'members' | 'candidates', after: after as string | null, prefix, name };
}

type UnitRow = { id: string; parent_id: string | null; kind: UnitKind; name: string; revision: string };

export class OrganizationUnitStore {
  constructor(private readonly organizations: OrganizationStore) {}

  /** Every open unit, with direct head counts and whether the viewer is in it. */
  async list(personId: string, organizationId: string, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(personId, organizationId, false, auth, async (db, viewerRole) => {
      const name = (await db.query<{ name: string }>('SELECT name FROM organizations WHERE id=$1', [organizationId])).rows[0]!.name;
      const rows = (await db.query<UnitRow & { members: number; mine: boolean; mine_lead: boolean }>(
        `SELECT u.id,u.parent_id,u.kind,u.name,u.revision::text AS revision,count(m.id)::int AS members,
            COALESCE(bool_or(m.person_id=$2),false) AS mine,COALESCE(bool_or(m.person_id=$2 AND m.is_lead),false) AS mine_lead
          FROM organization_units u LEFT JOIN organization_unit_members m ON m.unit_id=u.id AND m.ended_at IS NULL
          WHERE u.organization_id=$1 AND u.closed_at IS NULL GROUP BY u.id ORDER BY lower(u.name),u.id LIMIT $3`,
        [organizationId, personId, unitLimit])).rows;
      return { contract: organizationUnitsContract, organization: { id: organizationId.toLowerCase(), name }, viewerRole,
        units: rows.map(row => ({ id: row.id, parentId: row.parent_id, kind: row.kind, name: row.name, revision: row.revision,
          memberCount: row.members, viewerIsMember: row.mine, viewerIsLead: row.mine_lead })) };
    });
  }

  /** One page of the people in a unit, or (for managers) of members who could be added. */
  async people(personId: string, organizationId: string, unitId: string, source?: unknown, auth?: AuthenticatedSubject) {
    const query = peopleQuery(source);
    return this.organizations.readWorkspace(personId, organizationId, query.list === 'candidates', auth, async (db, viewerRole) => {
      await this.unit(db, organizationId, unitId);
      const rows = (await db.query<{ person_id: string; role: OrganizationRole; is_lead: boolean | null }>(
        // NAM-001: with a limited member list, an ordinary member sees the leads, the organization's managers and themselves.
        `SELECT o.person_id,o.role,m.is_lead FROM organization_memberships o JOIN organizations g ON g.id=o.organization_id
          LEFT JOIN organization_unit_members m ON m.unit_id=$2 AND m.person_id=o.person_id AND m.ended_at IS NULL
          WHERE o.organization_id=$1 AND o.status='active' AND (m.id IS NOT NULL)=$3
            AND ($4::uuid IS NULL OR o.person_id>$4::uuid) AND ($5::text IS NULL OR o.person_id::text LIKE $5 || '%')
            AND ($9::text IS NULL OR EXISTS(SELECT 1 FROM organization_member_names n
              WHERE n.organization_id=$1 AND n.person_id=o.person_id AND strpos(lower(n.name),lower($9))>0))
            AND ($7::boolean OR g.member_list_visibility='everyone' OR m.is_lead OR o.role<>'member' OR o.person_id=$8)
          ORDER BY o.person_id LIMIT $6`,
        [organizationId, unitId, query.list === 'members', query.after, query.prefix, pageSize + 1, viewerRole !== 'member', personId, query.name])).rows;
      const page = rows.slice(0, pageSize);
      return { contract: organizationUnitsContract, organizationId: organizationId.toLowerCase(), unitId: unitId.toLowerCase(),
        list: query.list, viewerRole, people: page.map(row => ({ personId: row.person_id, role: row.role, isLead: row.is_lead === true })),
        nextCursor: rows.length > pageSize ? page.at(-1)!.person_id : null };
    });
  }

  async create(actor: string, organizationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = createInput(value);
    return this.organizations.manageWorkspace(actor, organizationId, auth, async db => {
      const units = await this.open(db, organizationId);
      if (units.size >= unitLimit) return fail(409, 'too_many_units');
      this.place(units, input.kind, input.parentId);
      const id = randomUUID();
      await this.named(() => db.query('INSERT INTO organization_units(id,organization_id,parent_id,kind,name,created_by) VALUES($1,$2,$3,$4,$5,$6)',
        [id, organizationId, input.parentId, input.kind, input.name, actor]));
      await this.event(db, organizationId, id, actor, 'unit.created');
      return this.result(organizationId, id, '1', true);
    });
  }

  /** Renames and moves together. A repeated submission that already holds changes nothing. */
  async update(actor: string, organizationId: string, unitId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = updateInput(value);
    return this.organizations.manageWorkspace(actor, organizationId, auth, async db => {
      const unit = await this.unit(db, organizationId, unitId);
      const renamed = unit.name !== input.name, moved = unit.parent_id !== input.parentId;
      if (!renamed && !moved) return this.result(organizationId, unit.id, unit.revision, false);
      if (unit.revision !== input.expected) return fail(409, 'stale_unit');
      if (moved) this.place(await this.open(db, organizationId), unit.kind, input.parentId, unit.id);
      const revision = await this.named(async () => (await db.query<{ revision: string }>(
        'UPDATE organization_units SET name=$2,parent_id=$3,revision=revision+1 WHERE id=$1 RETURNING revision::text AS revision',
        [unit.id, input.name, input.parentId])).rows[0]!.revision);
      if (renamed) await this.event(db, organizationId, unit.id, actor, 'unit.renamed');
      if (moved) await this.event(db, organizationId, unit.id, actor, 'unit.moved');
      return this.result(organizationId, unit.id, revision, true);
    });
  }

  /** People stay in the organization and in their other units. Units inside must be moved or closed first. */
  async close(actor: string, organizationId: string, unitId: string, value: unknown, auth?: AuthenticatedSubject) {
    const body = object(value);
    if (!exactly(body, ['expectedRevision']) || !isRevision(body.expectedRevision)) return fail(400, 'invalid_unit');
    return this.organizations.manageWorkspace(actor, organizationId, auth, async db => {
      const unit = await this.unit(db, organizationId, unitId);
      if (unit.revision !== body.expectedRevision) return fail(409, 'stale_unit');
      if ((await db.query('SELECT 1 FROM organization_units WHERE parent_id=$1 AND closed_at IS NULL LIMIT 1', [unit.id])).rowCount) {
        return fail(409, 'unit_has_units');
      }
      await db.query(`UPDATE organization_unit_members SET ended_at=clock_timestamp(),ended_by=$2,end_reason='unit_closed'
        WHERE unit_id=$1 AND ended_at IS NULL`, [unit.id, actor]);
      const revision = (await db.query<{ revision: string }>(`UPDATE organization_units SET closed_at=clock_timestamp(),closed_by=$2,
        revision=revision+1 WHERE id=$1 RETURNING revision::text AS revision`, [unit.id, actor])).rows[0]!.revision;
      await this.event(db, organizationId, unit.id, actor, 'unit.closed');
      return this.result(organizationId, unit.id, revision, true);
    }, { before: db => this.lockGivenApps(db, unitId) });
  }

  /** All of the people change, or none do. Someone already in the asked state counts as unchanged. */
  async changeMembers(actor: string, organizationId: string, unitId: string, value: unknown, auth?: AuthenticatedSubject) {
    const { change, personIds } = memberInput(value);
    return this.organizations.manageWorkspace(actor, organizationId, auth, async db => {
      const unit = await this.unit(db, organizationId, unitId);
      let changed: string[];
      if (change === 'add') {
        const active = await db.query(`SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
          WHERE m.organization_id=$1 AND m.person_id=ANY($2::uuid[]) AND m.status='active'`, [organizationId, personIds]);
        if (active.rowCount !== personIds.length) return fail(409, 'unit_person_not_member');
        changed = (await db.query<{ person_id: string }>(`INSERT INTO organization_unit_members(id,unit_id,organization_id,person_id,added_by)
          SELECT gen_random_uuid(),$1,$2,p,$4 FROM unnest($3::uuid[]) p
          ON CONFLICT (unit_id,person_id) WHERE ended_at IS NULL DO NOTHING RETURNING person_id`,
        [unit.id, organizationId, personIds, actor])).rows.map(row => row.person_id);
      } else if (change === 'remove') {
        changed = (await db.query<{ person_id: string }>(`UPDATE organization_unit_members SET ended_at=clock_timestamp(),ended_by=$3,end_reason='removed'
          WHERE unit_id=$1 AND person_id=ANY($2::uuid[]) AND ended_at IS NULL RETURNING person_id`, [unit.id, personIds, actor])).rows.map(row => row.person_id);
      } else {
        const present = await db.query('SELECT 1 FROM organization_unit_members WHERE unit_id=$1 AND person_id=ANY($2::uuid[]) AND ended_at IS NULL',
          [unit.id, personIds]);
        if (present.rowCount !== personIds.length) return fail(409, 'person_not_in_unit');
        changed = (await db.query<{ person_id: string }>(`UPDATE organization_unit_members SET is_lead=$3
          WHERE unit_id=$1 AND person_id=ANY($2::uuid[]) AND ended_at IS NULL AND is_lead<>$3 RETURNING person_id`,
        [unit.id, personIds, change === 'set_lead'])).rows.map(row => row.person_id);
      }
      const action = { add: 'member.added', remove: 'member.removed', set_lead: 'lead.set', clear_lead: 'lead.cleared' }[change];
      for (const personId of changed.sort()) await this.event(db, organizationId, unit.id, actor, action, personId);
      return { contract: organizationUnitsContract, organizationId: organizationId.toLowerCase(), unitId: unit.id, change, changed: changed.length };
    }, { before: db => this.lockGivenApps(db, unitId) });
  }

  /** Installations come before the organization in the lock order, so a change that
   * starts or ends access through this unit cannot deadlock with ending an installation. */
  private async lockGivenApps(db: PoolClient, unitId: string) {
    if (validId(unitId)) await db.query(`SELECT 1 FROM organization_installations WHERE id IN
      (SELECT installation_id FROM organization_unit_app_rules WHERE unit_id=$1 AND ended_at IS NULL) ORDER BY id FOR KEY SHARE`, [unitId]);
  }

  private async unit(db: PoolClient, organizationId: string, unitId: string): Promise<UnitRow> {
    if (!validId(unitId)) return fail(404, 'unit_not_found');
    const row = (await db.query<UnitRow>(`SELECT id,parent_id,kind,name,revision::text AS revision FROM organization_units
      WHERE id=$1 AND organization_id=$2 AND closed_at IS NULL`, [unitId, organizationId])).rows[0];
    return row ?? fail(404, 'unit_not_found');
  }

  private async open(db: PoolClient, organizationId: string) {
    const rows = (await db.query<UnitRow>(`SELECT id,parent_id,kind,name,revision::text AS revision FROM organization_units
      WHERE organization_id=$1 AND closed_at IS NULL`, [organizationId])).rows;
    return new Map(rows.map(row => [row.id, row]));
  }

  /** A branch sits only in a branch, a department in a branch or department, and
   * a team anywhere; never inside itself, and at most six levels deep. */
  private place(units: Map<string, UnitRow>, kind: UnitKind, parentId: string | null, moving?: string) {
    if (parentId === null) return;
    const holder = units.get(parentId) ?? fail(409, 'unit_parent_not_found');
    if (unitKinds.indexOf(holder.kind) > unitKinds.indexOf(kind)) return fail(409, 'unit_kind_not_allowed_here');
    let above = 0;
    for (let at: UnitRow | undefined = holder; at; at = at.parent_id ? units.get(at.parent_id) : undefined) {
      if (at.id === moving) return fail(409, 'unit_inside_itself');
      above++;
    }
    const height = (id: string): number => 1 + Math.max(0, ...[...units.values()].filter(row => row.parent_id === id).map(row => height(row.id)));
    if (above + (moving ? height(moving) : 1) > unitDepthLimit) return fail(409, 'unit_too_deep');
  }

  private async named<T>(write: () => Promise<T>): Promise<T> {
    try { return await write(); }
    catch (error) {
      if ((error as { code?: string; constraint?: string }).code === '23505') return fail(409, 'unit_name_taken');
      throw error;
    }
  }

  private async event(db: PoolClient, organizationId: string, unitId: string, actor: string, action: string, target: string | null = null) {
    await db.query(`INSERT INTO organization_unit_events(organization_id,unit_id,actor_person_id,target_person_id,action,name,parent_id)
      SELECT $1,id,$3,$4,$5,name,parent_id FROM organization_units WHERE id=$2`, [organizationId, unitId, actor, target, action]);
  }

  private result(organizationId: string, id: string, revision: string, changed: boolean) {
    return { contract: organizationUnitsContract, organizationId: organizationId.toLowerCase(), id, revision, changed };
  }
}
