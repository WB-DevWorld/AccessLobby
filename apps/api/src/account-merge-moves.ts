import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { recordDeparture } from './organization-departures.js';
import { saveMemberName } from './organization-member-names.js';
import type { OrganizationRole } from './organizations.js';

/**
 * MRG-001. What a merge moves from the closing account to the account that
 * stays, and how an undo gives it back. Each step runs in the caller's
 * transaction, which already holds the organizations, both memberships and
 * both people.
 *
 * Moving never adds: teams, jobs, group places and app access keep their own
 * end dates, and a guest stays a guest until the same day. An undo returns only
 * what is still as the merge left it, so nothing a company has since ended
 * comes back.
 */
const rank: Record<OrganizationRole, number> = { member: 0, administrator: 1, owner: 2 };
export const higherRole = (left: OrganizationRole, right: OrganizationRole) => rank[left] > rank[right];

/** Everything one membership consists of. Dates stay text, so that no microsecond is lost. */
export interface MembershipCopy {
  role: OrganizationRole; name: string | null; job: { job: string; key: string } | null;
  participation: { kind: string; supplierName: string | null; sponsor: string; endsAt: string } | null;
  units: { unitId: string; lead: boolean }[];
  places: { groupId: string; ruleIds: string[] }[];
  access: { installationId: string; capability: string; groupId: string | null; endsAt: string; ruleIds: string[] }[];
}
type MembershipMove = { given: MembershipCopy; keptTerm: string; keptRoleBefore: OrganizationRole | null; keptRoleAfter: OrganizationRole };
export interface MoveRow { kind: 'membership' | 'application' | 'application_group' | 'test_application' | 'favourite' | 'machine'; target_id: string; details: unknown }

const openTerm = async (db: PoolClient, organizationId: string, personId: string) => (await db.query<{ id: string; role: OrganizationRole }>(
  `SELECT t.id,m.role FROM organization_membership_periods t JOIN organization_memberships m ON m.organization_id=t.organization_id AND m.person_id=t.person_id
    WHERE t.organization_id=$1 AND t.person_id=$2 AND t.ended_at IS NULL AND m.status='active'`, [organizationId, personId])).rows[0];
const event = (db: PoolClient, organizationId: string, actor: string, target: string, action: string) => db.query(
  'INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action) VALUES($1,$2,$3,$4)', [organizationId, actor, target, action]);

async function copyMembership(db: PoolClient, organizationId: string, personId: string, term: { id: string; role: OrganizationRole }): Promise<MembershipCopy> {
  const row = (await db.query<{ copy: Omit<MembershipCopy, 'role'> }>(`SELECT json_build_object(
      'name',(SELECT n.name FROM organization_member_names n WHERE n.organization_id=$1 AND n.person_id=$2),
      'job',(SELECT json_build_object('job',j.job,'key',j.job_key) FROM organization_member_jobs j WHERE j.term_id=$3 AND j.ended_at IS NULL),
      'participation',(SELECT json_build_object('kind',e.kind,'supplierName',e.supplier_name,'sponsor',e.sponsor_person_id,'endsAt',e.ends_at)
        FROM organization_external_participants e WHERE e.term_id=$3 AND e.ended_at IS NULL),
      'units',(SELECT coalesce(json_agg(json_build_object('unitId',u.unit_id,'lead',u.is_lead) ORDER BY u.unit_id),'[]')
        FROM organization_unit_members u WHERE u.organization_id=$1 AND u.person_id=$2 AND u.ended_at IS NULL),
      'places',(SELECT coalesce(json_agg(json_build_object('groupId',g.group_id,'ruleIds',
          ARRAY(SELECT x.rule_id FROM organization_job_rule_effects x WHERE x.group_member_id=g.id)) ORDER BY g.group_id),'[]')
        FROM assignment_group_members g WHERE g.term_id=$3 AND g.ended_at IS NULL),
      'access',(SELECT coalesce(json_agg(json_build_object('installationId',a.installation_id,'capability',a.capability,'groupId',
          (SELECT g.group_id FROM assignment_group_members g WHERE g.id=a.group_member_id),'endsAt',a.expires_at,
          'ruleIds',ARRAY(SELECT x.rule_id FROM organization_job_rule_effects x WHERE x.assignment_id=a.id)) ORDER BY a.id),'[]')
        FROM organization_assignments a WHERE a.term_id=$3 AND a.ended_at IS NULL AND a.expires_at>clock_timestamp())) AS copy`,
  [organizationId, personId, term.id])).rows[0]!;
  return { ...row.copy, role: term.role };
}

/** False when a guest's or supplier's last day has passed: then nothing is left to give. */
async function giveMembership(db: PoolClient, organizationId: string, personId: string, actor: string, copy: MembershipCopy): Promise<string | null> {
  if (copy.participation && Date.parse(copy.participation.endsAt) <= Date.now()) return null;
  await db.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')
    ON CONFLICT(organization_id,person_id) DO UPDATE SET role=EXCLUDED.role,status='active',joined_at=now(),ended_at=NULL`, [organizationId, personId, copy.role]);
  await event(db, organizationId, actor, personId, 'membership.account_merged');
  const term = (await openTerm(db, organizationId, personId))!.id;
  if (copy.participation) await db.query(`INSERT INTO organization_external_participants(id,organization_id,term_id,kind,supplier_name,sponsor_person_id,ends_at,set_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), organizationId, term, copy.participation.kind, copy.participation.supplierName, copy.participation.sponsor, copy.participation.endsAt, actor]);
  if (copy.name) await saveMemberName(db, organizationId, personId, copy.name);
  if (copy.job) await db.query('INSERT INTO organization_member_jobs(id,organization_id,term_id,job,job_key,set_by) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(), organizationId, term, copy.job.job, copy.job.key, actor]);
  await db.query(`INSERT INTO organization_unit_members(id,unit_id,organization_id,person_id,is_lead,added_by)
    SELECT gen_random_uuid(),u.id,$1,$2,x.lead,$3 FROM jsonb_to_recordset($4::jsonb) AS x("unitId" uuid,lead boolean)
      JOIN organization_units u ON u.id=x."unitId" AND u.organization_id=$1 AND u.closed_at IS NULL ORDER BY u.id`,
  [organizationId, personId, actor, JSON.stringify(copy.units)]);
  // Joining a team applies its app rules with a fresh number of days. The copy
  // below replaces them, so access that was shorter, or already ended, stays so.
  await db.query(`UPDATE organization_assignments SET ended_at=clock_timestamp(),ended_by=$2,end_reason='ended' WHERE term_id=$1 AND ended_at IS NULL`, [term, actor]);
  await db.query(`UPDATE assignment_group_members SET ended_at=clock_timestamp(),ended_by=$2,end_reason='removed'
    WHERE term_id=$1 AND ended_at IS NULL AND NOT group_id=ANY($3::uuid[])`, [term, actor, copy.places.map(place => place.groupId)]);
  await db.query(`INSERT INTO assignment_group_members(id,group_id,installation_id,organization_id,term_id,added_by)
    SELECT gen_random_uuid(),g.id,g.installation_id,g.organization_id,$2,$3 FROM assignment_groups g JOIN organization_installations i ON i.id=g.installation_id AND i.state='confirmed'
      WHERE g.id=ANY($4::uuid[]) AND g.organization_id=$1 ORDER BY g.id ON CONFLICT (group_id,term_id) WHERE ended_at IS NULL DO NOTHING`,
  [organizationId, term, actor, copy.places.map(place => place.groupId)]);
  await db.query(`INSERT INTO organization_job_rule_effects(rule_id,term_id,group_member_id)
    SELECT r.id,$1,g.id FROM jsonb_to_recordset($2::jsonb) AS x("groupId" uuid,"ruleIds" uuid[]) JOIN organization_job_rules r ON r.id=ANY(x."ruleIds") AND r.ended_at IS NULL
      JOIN assignment_group_members g ON g.group_id=x."groupId" AND g.term_id=$1 AND g.ended_at IS NULL`, [term, JSON.stringify(copy.places)]);
  await db.query('UPDATE assignment_groups SET revision=revision+1 WHERE id=ANY($1::uuid[]) AND organization_id=$2', [copy.places.map(place => place.groupId), organizationId]);
  for (const item of copy.access) {
    const id = (await db.query<{ id: string }>(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,group_member_id,expires_at,created_by)
      SELECT gen_random_uuid(),i.id,$1,$2,$3,CASE WHEN $4::uuid IS NULL THEN 'direct' ELSE 'group' END,g.id,$5,$6 FROM organization_installations i
        LEFT JOIN assignment_group_members g ON g.group_id=$4 AND g.term_id=$2 AND g.ended_at IS NULL
        WHERE i.id=$7 AND i.organization_id=$1 AND i.state='confirmed' AND ($4::uuid IS NULL OR g.id IS NOT NULL) AND $5::timestamptz>clock_timestamp()
      RETURNING id`, [organizationId, term, item.capability, item.groupId, item.endsAt, actor, item.installationId])).rows[0]?.id;
    if (id) await db.query(`INSERT INTO organization_job_rule_effects(rule_id,term_id,assignment_id)
      SELECT id,$2,$3 FROM organization_job_rules WHERE id=ANY($1::uuid[]) AND ended_at IS NULL`, [item.ruleIds, term, id]);
  }
  return term;
}

/** As when somebody leaves by themselves: their access, their open invitations and their entry to the company's own apps end. */
async function endMembership(db: PoolClient, organizationId: string, personId: string, actor: string) {
  await db.query("UPDATE organization_memberships SET status='left',ended_at=now() WHERE organization_id=$1 AND person_id=$2 AND status='active'", [organizationId, personId]);
  await event(db, organizationId, actor, personId, 'membership.left');
  await recordDeparture(db, organizationId, actor, personId, 'left');
  for (const table of ['organization_invitations', 'organization_email_invitations']) await db.query(
    `UPDATE ${table} SET status='revoked',decided_at=clock_timestamp() WHERE organization_id=$1 AND invited_by=$2 AND status='pending'`, [organizationId, personId]);
}

async function setRole(db: PoolClient, organizationId: string, personId: string, actor: string, role: OrganizationRole) {
  await db.query("UPDATE organization_memberships SET role=$3 WHERE organization_id=$1 AND person_id=$2 AND status='active' AND role<>$3", [organizationId, personId, role]);
  await event(db, organizationId, actor, personId, `membership.role.${role}`);
}

const save = (db: PoolClient, mergeId: string, kind: MoveRow['kind'], targets: string[], organizationId: string | null = null, details: unknown = {}) => db.query(
  `INSERT INTO account_merge_moves(merge_id,kind,target_id,organization_id,details) SELECT $1,$2,id,$4,$5::jsonb FROM unnest($3::uuid[]) AS moved(id)`,
  [mergeId, kind, targets, organizationId, JSON.stringify(details)]);

/** Moves one organization. `higherAllowed` says that an owner agreed to the higher role. */
export async function moveMembership(db: PoolClient, mergeId: string, organizationId: string, closing: string, kept: string, actor: string,
  higherAllowed: boolean): Promise<void> {
  const from = await openTerm(db, organizationId, closing);
  if (!from) return;
  const given = await copyMembership(db, organizationId, closing, from), own = await openTerm(db, organizationId, kept);
  let keptTerm: string | null, keptRoleAfter = given.role;
  if (own) {
    // The person already belongs here with the account that stays. It keeps its own place and access.
    const otherOwner = (await db.query(`SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
      WHERE m.organization_id=$1 AND m.role='owner' AND m.status='active' AND m.person_id<>$2`, [organizationId, closing])).rowCount !== 0;
    // Without another owner nobody could agree, and the organization would be left without one.
    const raised = higherRole(given.role, own.role) && (higherAllowed || (given.role === 'owner' && !otherOwner));
    keptTerm = own.id; keptRoleAfter = raised ? given.role : own.role;
    if (raised) {
      await db.query(`UPDATE organization_external_participants SET ended_at=clock_timestamp(),ended_by=$2,end_reason='made_member' WHERE term_id=$1 AND ended_at IS NULL`, [own.id, actor]);
      await setRole(db, organizationId, kept, actor, given.role);
    }
  } else keptTerm = await giveMembership(db, organizationId, kept, actor, given);
  // A company's service or AI agent goes on with the same person.
  const machines = keptTerm ? (await db.query<{ id: string }>(`UPDATE machine_identities SET responsible_person_id=$3,version=version+1
    WHERE owner_organization_id=$1 AND responsible_person_id=$2 AND status IN ('requested','approved') RETURNING id`, [organizationId, closing, kept])).rows.map(row => row.id) : [];
  await endMembership(db, organizationId, closing, actor);
  if (!keptTerm) return;
  const details: MembershipMove = { given, keptTerm, keptRoleBefore: own?.role ?? null, keptRoleAfter };
  await save(db, mergeId, 'membership', [organizationId], organizationId, details);
  await save(db, mergeId, 'machine', machines, organizationId);
}

/** Apps, app groups and test apps in the person's own name, and favourites. */
export async function movePersonalItems(db: PoolClient, mergeId: string, closing: string, kept: string, actor: string): Promise<void> {
  const ids = async (sql: string) => (await db.query<{ id: string }>(sql, [closing, kept])).rows.map(row => row.id);
  const apps = await ids(`UPDATE applications SET owner_person_id=$2 WHERE owner_person_id=$1 AND owner_organization_id IS NULL AND status<>'cancelled' RETURNING id`);
  await appEvents(db, apps, actor, kept, 'application.owner_account_merged');
  await save(db, mergeId, 'application', apps);
  await save(db, mergeId, 'application_group', await ids('UPDATE application_groups SET owner_person_id=$2 WHERE owner_person_id=$1 AND owner_organization_id IS NULL RETURNING id'));
  await save(db, mergeId, 'test_application', await ids('UPDATE test_applications SET created_by=$2 WHERE created_by=$1 AND ended_at IS NULL RETURNING application_id AS id'));
  // A copy: the closing account's own list goes with its deletion.
  await save(db, mergeId, 'favourite', await ids(`INSERT INTO person_favourite_applications(person_id,application_id,added_at)
    SELECT $2,application_id,added_at FROM person_favourite_applications WHERE person_id=$1 ON CONFLICT DO NOTHING RETURNING application_id AS id`));
}
const appEvents = (db: PoolClient, apps: string[], actor: string, target: string, action: string) => db.query(
  'INSERT INTO application_events(application_id,actor_person_id,target_person_id,action) SELECT id,$2,$3,$4 FROM unnest($1::uuid[]) AS moved(id)', [apps, actor, target, action]);

/** Gives everything back that is still as the merge left it. Returns how many items stayed because they had changed. */
export async function undoMoves(db: PoolClient, mergeId: string, moves: MoveRow[], closing: string, kept: string, actor: string): Promise<number> {
  let left = 0;
  const of = (kind: MoveRow['kind']) => moves.filter(move => move.kind === kind);
  const back = async (kind: MoveRow['kind'], sql: string) => {
    const targets = of(kind).map(move => move.target_id);
    if (!targets.length) return [];
    const done = (await db.query<{ id: string }>(sql, [targets, closing, kept])).rows.map(row => row.id);
    if (done.length) await db.query('UPDATE account_merge_moves SET undone_at=clock_timestamp() WHERE merge_id=$1 AND kind=$2 AND target_id=ANY($3::uuid[])', [mergeId, kind, done]);
    left += targets.length - done.length;
    return done;
  };
  for (const move of of('membership')) {
    const { given, keptTerm, keptRoleBefore, keptRoleAfter } = move.details as MembershipMove, organizationId = move.target_id;
    const now = await openTerm(db, organizationId, kept);
    // The company ended or changed this membership since, or let the closed account in again. Its own decision stands.
    if (!now || now.id !== keptTerm || (keptRoleBefore && now.role !== keptRoleAfter) || await openTerm(db, organizationId, closing)) { left += 1; continue; }
    // A moved place goes back as it is today. Where both accounts had one, the closed account's own returns.
    const copy = keptRoleBefore ? given : await copyMembership(db, organizationId, kept, now);
    if (!await giveMembership(db, organizationId, closing, actor, copy)) { left += 1; continue; }
    if (!keptRoleBefore) await endMembership(db, organizationId, kept, actor);
    else if (keptRoleBefore !== now.role) await setRole(db, organizationId, kept, actor, keptRoleBefore);
    await db.query("UPDATE account_merge_moves SET undone_at=clock_timestamp() WHERE merge_id=$1 AND kind='membership' AND target_id=$2", [mergeId, organizationId]);
  }
  await back('machine', `UPDATE machine_identities m SET responsible_person_id=$2,version=version+1 WHERE id=ANY($1::uuid[]) AND responsible_person_id=$3 AND status IN ('requested','approved')
    AND EXISTS(SELECT 1 FROM organization_memberships o WHERE o.organization_id=m.owner_organization_id AND o.person_id=$2 AND o.status='active') RETURNING id`);
  const apps = await back('application', `UPDATE applications SET owner_person_id=$2 WHERE id=ANY($1::uuid[]) AND owner_person_id=$3 AND owner_organization_id IS NULL AND status<>'cancelled' RETURNING id`);
  await appEvents(db, apps, actor, closing, 'application.owner_merge_undone');
  await back('application_group', 'UPDATE application_groups SET owner_person_id=$2 WHERE id=ANY($1::uuid[]) AND owner_person_id=$3 AND owner_organization_id IS NULL RETURNING id');
  await back('test_application', 'UPDATE test_applications SET created_by=$2 WHERE application_id=ANY($1::uuid[]) AND created_by=$3 AND ended_at IS NULL RETURNING application_id AS id');
  // The closed account still has its own list, so only the copies go.
  const copied = of('favourite').map(move => move.target_id);
  if (copied.length) await db.query('DELETE FROM person_favourite_applications WHERE person_id=$2 AND application_id=ANY($1::uuid[])', [copied, kept]);
  return left;
}
