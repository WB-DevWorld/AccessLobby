import type { PoolClient } from 'pg';
import { stopIdentity } from './machine-identities.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, type OperatorRole } from './operators.js';
import { writeRoleChange } from './platform-roles.js';

/**
 * RST-003. The part of the restore record about who may do what: people removed
 * from an organization, access that was ended, and keys that were taken away.
 *
 * A stay, a reason or a key that ended has its own ID, so repeating its end can
 * never touch one that was given later. What was ended and then given again
 * before the damage is left out: the person should have it. As in the rest of
 * the record, nothing here gives access to anybody.
 */
interface EndedMembership { period_id: string; organization_id: string; person_id: string; end_reason: 'left' | 'removed'; ended_at: string }
interface LowerRole { organization_id: string; person_id: string; role: OrganizationRole }
interface EndedGrant { application_id: string; person_id: string; ended_at: string }
interface EndedInstallation { id: string; ended_by: string; ended_at: string }
interface EndedRow { id: string; ended_at: string; ended_by: string | null; end_reason: string }
interface RevokedOperatorRole { person_id: string; role: OperatorRole; revoked_at: string; revoke_reference: string }
interface TakenAway { id: string; at: string; by: string }
interface EndedPermission { id: string; ended_at: string; ended_by: string | null; ended_side: string }
type OrganizationRole = 'owner' | 'administrator' | 'member';

/** Rows that only end, once. The order matters: a rule before the stays it made, a stay before the reasons that hang on it.
 * `again` is true when the live database holds an open row that gives the same thing. */
const endedTables = {
  organization_unit_app_rules: 'n.installation_id=x.installation_id AND n.unit_id=x.unit_id AND n.capabilities@>x.capabilities',
  organization_job_rules: 'n.installation_id=x.installation_id AND n.job_key=x.job_key AND n.group_id=x.group_id AND n.capabilities@>x.capabilities',
  organization_unit_members: 'n.unit_id=x.unit_id AND n.person_id=x.person_id',
  assignment_group_members: 'n.group_id=x.group_id AND EXISTS(SELECT 1 FROM organization_membership_periods a JOIN organization_membership_periods b ON b.person_id=a.person_id WHERE a.id=n.term_id AND b.id=x.term_id)',
  organization_assignments: 'n.installation_id=x.installation_id AND n.capability=x.capability AND n.expires_at>now() AND EXISTS(SELECT 1 FROM organization_membership_periods a JOIN organization_membership_periods b ON b.person_id=a.person_id WHERE a.id=n.term_id AND b.id=x.term_id)',
  organization_delegations: 'n.installation_id=x.installation_id AND n.capability=x.capability AND n.ends_at>now() AND EXISTS(SELECT 1 FROM organization_membership_periods a JOIN organization_membership_periods b ON b.person_id=a.person_id WHERE a.id=n.delegate_term_id AND b.id=x.delegate_term_id)',
} as const;
type EndedTable = keyof typeof endedTables;
const invitationTables = ['organization_invitations', 'organization_email_invitations'] as const;

export interface EndedAccess {
  memberships: EndedMembership[]; roles: LowerRole[]; grants: EndedGrant[]; installations: EndedInstallation[];
  ended: Record<EndedTable, EndedRow[]>; invitations: Record<typeof invitationTables[number], string[]>;
  operatorRoles: RevokedOperatorRole[]; machines: string[]; machinePermissions: EndedPermission[];
  applicationKeys: TakenAway[]; staffImportKeys: TakenAway[]; suspendedApplications: string[];
}
export interface AccessChanges {
  membershipsEnded: number; rolesLowered: number; grantsRevoked: number; installationsEnded: number; accessEnded: number; invitationsClosed: number;
  operatorRolesRevoked: number; machinesStopped: number; machinePermissionsEnded: number; keysRemoved: number;
}
export const noAccessChanges = (): AccessChanges => ({ membershipsEnded: 0, rolesLowered: 0, grantsRevoked: 0, installationsEnded: 0, accessEnded: 0,
  invitationsClosed: 0, operatorRolesRevoked: 0, machinesStopped: 0, machinePermissionsEnded: 0, keysRemoved: 0 });
export type AccessAttention =
  | { kind: 'last_owner'; organizationId: string; personId: string }
  | { kind: 'last_platform_owner'; personId: string }
  | { kind: 'app_without_key' | 'suspended_app'; applicationId: string };

const lists = ['memberships', 'roles', 'grants', 'installations', 'operatorRoles', 'machines', 'machinePermissions', 'applicationKeys', 'staffImportKeys', 'suspendedApplications'] as const;
export function validEndedAccess(value: unknown): value is EndedAccess {
  const access = value as EndedAccess | null;
  return !!access && typeof access === 'object' && lists.every(name => Array.isArray(access[name])) &&
    !!access.ended && Object.keys(endedTables).every(name => Array.isArray(access.ended[name as EndedTable])) &&
    !!access.invitations && invitationTables.every(name => Array.isArray(access.invitations[name]));
}

/** Reads only, inside the transaction of the whole record. */
export async function takeEndedAccess(rows: <T>(sql: string) => Promise<T[]>): Promise<EndedAccess> {
  // MRG-001: what ended because two accounts were joined is not a stop by anybody. Repeated on a backup without the merge,
  // it would leave the person with neither membership.
  const mergedTerms = `SELECT t.id FROM account_merges g JOIN account_merge_moves v ON v.merge_id=g.id AND v.kind='membership' JOIN organization_membership_periods t
    ON t.organization_id=v.organization_id AND t.person_id=g.closing_person_id AND t.end_reason='left' AND t.ended_at BETWEEN v.moved_at-interval '1 minute' AND v.moved_at WHERE g.status IN ('merged','finished')`;
  const byMerge = (table: string) => table === 'organization_unit_members'
    ? `x.end_reason='membership_ended' AND EXISTS(SELECT 1 FROM organization_membership_periods t WHERE t.id IN (${mergedTerms}) AND t.organization_id=x.organization_id AND t.person_id=x.person_id AND abs(extract(epoch FROM x.ended_at-t.ended_at))<60)`
    : table === 'assignment_group_members' || table === 'organization_assignments' ? `x.end_reason IN ('term_ended','group_membership_ended') AND x.term_id IN (${mergedTerms})` : 'false';
  const ended = {} as EndedAccess['ended'], invitations = {} as EndedAccess['invitations'];
  for (const [table, again] of Object.entries(endedTables)) {
    ended[table as EndedTable] = await rows<EndedRow>(`SELECT x.id,x.ended_at,x.ended_by,x.end_reason FROM ${table} x WHERE x.ended_at IS NOT NULL AND NOT (${byMerge(table)})
      AND NOT EXISTS(SELECT 1 FROM ${table} n WHERE n.ended_at IS NULL AND ${again})`);
  }
  for (const table of invitationTables) {
    // Someone who accepted and is still in may accept again if the backup lost their membership.
    const by = table === 'organization_invitations' ? 'i.invited_person_id' : 'i.answered_by';
    invitations[table] = (await rows<{ id: string }>(`SELECT i.id FROM ${table} i WHERE i.status<>'pending' AND NOT (i.status='accepted' AND EXISTS(
      SELECT 1 FROM organization_memberships m WHERE m.organization_id=i.organization_id AND m.person_id=${by} AND m.status='active'))`)).map(row => row.id);
  }
  return { ended, invitations,
    memberships: await rows(`SELECT p.id AS period_id,p.organization_id,p.person_id,p.end_reason,p.ended_at FROM organization_membership_periods p WHERE p.ended_at IS NOT NULL AND p.id NOT IN (${mergedTerms})
      AND NOT EXISTS(SELECT 1 FROM organization_membership_periods n WHERE n.organization_id=p.organization_id AND n.person_id=p.person_id AND n.ended_at IS NULL)`),
    // Everybody who is in now and whose role may once have been a higher one.
    roles: await rows(`SELECT m.organization_id,m.person_id,m.role FROM organization_memberships m WHERE m.status='active' AND m.role<>'owner'
      AND EXISTS(SELECT 1 FROM organization_membership_periods p WHERE p.organization_id=m.organization_id AND p.person_id=m.person_id AND (p.revision>1 OR p.ended_at IS NOT NULL))`),
    grants: await rows("SELECT application_id,person_id,revoked_at AS ended_at FROM application_grants WHERE status='revoked' AND revoked_at IS NOT NULL"),
    installations: await rows("SELECT id,ended_by,ended_at FROM organization_installations WHERE state='ended'"),
    operatorRoles: await rows('SELECT person_id,role,revoked_at,revoke_reference FROM platform_operator_roles WHERE revoked_at IS NOT NULL'),
    machines: (await rows<{ id: string }>("SELECT id FROM machine_identities WHERE status='stopped'")).map(row => row.id),
    machinePermissions: await rows("SELECT id,ended_at,ended_by,ended_side FROM machine_app_permissions WHERE status='ended'"),
    applicationKeys: await rows('SELECT id,removed_at AS at,removed_by AS by FROM application_keys WHERE removed_at IS NOT NULL'),
    staffImportKeys: await rows('SELECT id,revoked_at AS at,revoked_by AS by FROM staff_import_keys WHERE revoked_at IS NOT NULL'),
    suspendedApplications: (await rows<{ id: string }>("SELECT id FROM applications WHERE status='suspended'")).map(row => row.id) };
}

/** Everybody the record names as the one who did something. */
export const accessActors = (access: EndedAccess) => [...access.installations.map(row => row.ended_by), ...Object.values(access.ended).flat().map(row => row.ended_by),
  ...access.machinePermissions.map(row => row.ended_by), ...[...access.applicationKeys, ...access.staffImportKeys].map(row => row.by)].filter(id => id !== null);

const rank = "array_position(ARRAY['member','administrator','owner'],";

/** An organization keeps at least one owner here. Without this, a handover that the backup does not know would leave nobody in charge. */
async function anotherOwner(db: PoolClient, organizationId: string, personId: string) {
  return (await db.query(`SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
    WHERE m.organization_id=$1 AND m.person_id<>$2 AND m.role='owner' AND m.status='active'`, [organizationId, personId])).rowCount !== 0;
}

export async function repeatEndedAccess(db: PoolClient, access: EndedAccess, takenAt: string, operator: string, reference: string, actor: (id: string | null) => string) {
  const changes = noAccessChanges(), attention: AccessAttention[] = [];
  const json = (value: unknown) => JSON.stringify(value);
  const event = (organizationId: string, personId: string, action: string) => db.query(
    'INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action) VALUES($1,$2,$3,$4)', [organizationId, operator, personId, action]);

  // Operator roles first: an account whose role is gone can then be suspended with the rest of the record.
  const roles = (await db.query<{ person_id: string; role: OperatorRole }>(`SELECT o.person_id,o.role FROM jsonb_to_recordset($1::jsonb) AS r(person_id uuid,role text,revoked_at timestamptz)
    JOIN platform_operator_roles o ON o.person_id=r.person_id AND o.role=r.role JOIN persons p ON p.id=o.person_id
    WHERE ${currentOperatorRole('o')} AND o.granted_at<r.revoked_at ORDER BY o.person_id,o.role FOR UPDATE OF p`, [json(access.operatorRoles)])).rows;
  for (const row of roles) {
    try { if (await writeRoleChange(db, row.person_id, 'revoke', row.role, reference, operator)) changes.operatorRolesRevoked += 1; }
    catch (error) {
      if (!(error instanceof OperatorError) || error.code !== 'last_platform_owner') throw error;
      attention.push({ kind: 'last_platform_owner', personId: row.person_id });
    }
  }

  // Memberships. Ending one also ends the person's access, jobs, teams and lent access there (migrations 036 to 067).
  const gone = (await db.query<EndedMembership & { role: string }>(`SELECT r.*,m.role FROM jsonb_to_recordset($1::jsonb) AS r(period_id uuid,organization_id uuid,person_id uuid,end_reason text,ended_at timestamptz)
    JOIN organization_membership_periods p ON p.id=r.period_id AND p.ended_at IS NULL
    JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
    ORDER BY (m.role='owner'),r.organization_id,r.person_id FOR UPDATE OF m`, [json(access.memberships)])).rows;
  const lower = (await db.query<LowerRole & { was: string }>(`SELECT r.*,m.role AS was FROM jsonb_to_recordset($1::jsonb) AS r(organization_id uuid,person_id uuid,role text)
    JOIN organization_memberships m ON m.organization_id=r.organization_id AND m.person_id=r.person_id AND m.status='active'
    WHERE ${rank}m.role)>${rank}r.role) AND NOT EXISTS(SELECT 1 FROM organization_events e WHERE e.organization_id=m.organization_id
      AND e.target_person_id=m.person_id AND e.action LIKE 'membership.role.%' AND e.occurred_at>$2::timestamptz)
    ORDER BY r.organization_id,r.person_id FOR UPDATE OF m`, [json(access.roles), takenAt])).rows;
  /** An invitation never outlives the right to send it. */
  const closeSent = async (organizationId: string, inviter: string, sent: string[]) => {
    for (const table of invitationTables) changes.invitationsClosed += (await db.query(`UPDATE ${table} SET status='revoked',decided_at=clock_timestamp()
      WHERE organization_id=$1 AND invited_by=$2 AND status='pending' AND role=ANY($3::text[])`, [organizationId, inviter, sent])).rowCount ?? 0;
  };
  for (const row of gone) {
    if (row.role === 'owner' && !await anotherOwner(db, row.organization_id, row.person_id)) {
      attention.push({ kind: 'last_owner', organizationId: row.organization_id, personId: row.person_id }); continue;
    }
    await db.query('UPDATE organization_memberships SET status=$3,ended_at=$4 WHERE organization_id=$1 AND person_id=$2', [row.organization_id, row.person_id, row.end_reason, row.ended_at]);
    await event(row.organization_id, row.person_id, `membership.${row.end_reason}`);
    await closeSent(row.organization_id, row.person_id, ['administrator', 'member']);
    changes.membershipsEnded += 1;
  }
  for (const row of lower) {
    if (row.was === 'owner' && !await anotherOwner(db, row.organization_id, row.person_id)) {
      attention.push({ kind: 'last_owner', organizationId: row.organization_id, personId: row.person_id }); continue;
    }
    await db.query('UPDATE organization_memberships SET role=$3 WHERE organization_id=$1 AND person_id=$2', [row.organization_id, row.person_id, row.role]);
    await event(row.organization_id, row.person_id, `membership.role.${row.role}`);
    await closeSent(row.organization_id, row.person_id, row.role === 'administrator' ? ['administrator'] : ['administrator', 'member']);
    changes.rolesLowered += 1;
  }
  for (const table of invitationTables) changes.invitationsClosed += (await db.query(`UPDATE ${table} SET status='revoked',decided_at=clock_timestamp()
    WHERE id=ANY($1::uuid[]) AND status='pending'`, [access.invitations[table]])).rowCount ?? 0;

  const revoked = (await db.query<{ application_id: string; person_id: string }>(`UPDATE application_grants g SET status='revoked',revoked_at=r.ended_at
    FROM jsonb_to_recordset($1::jsonb) AS r(application_id uuid,person_id uuid,ended_at timestamptz)
    WHERE g.application_id=r.application_id AND g.person_id=r.person_id AND g.status='active' AND g.granted_at<r.ended_at RETURNING g.application_id,g.person_id`, [json(access.grants)])).rows;
  for (const row of revoked) await db.query("INSERT INTO application_events(application_id,actor_person_id,target_person_id,action) VALUES($1,$2,$3,'application.revoked')",
    [row.application_id, operator, row.person_id]);
  changes.grantsRevoked = revoked.length;

  // A confirmed installation ends; an offer that was accepted and ended later is taken back.
  const installations = json(access.installations.map(row => ({ ...row, ended_by: actor(row.ended_by) })));
  changes.installationsEnded = (await db.query(`UPDATE organization_installations i SET state=CASE WHEN i.state='confirmed' THEN 'ended' ELSE 'withdrawn' END,revision=i.revision+1,
      ended_by=CASE WHEN i.state='confirmed' THEN r.ended_by END,ended_at=CASE WHEN i.state='confirmed' THEN r.ended_at END
    FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,ended_by uuid,ended_at timestamptz) WHERE i.id=r.id AND i.state IN ('offered','confirmed')`, [installations])).rowCount ?? 0;
  for (const table of Object.keys(endedTables) as EndedTable[]) {
    const list = json(access.ended[table].map(row => ({ ...row, ended_by: row.ended_by && actor(row.ended_by) })));
    changes.accessEnded += (await db.query(`UPDATE ${table} x SET ended_at=r.ended_at,ended_by=r.ended_by,end_reason=r.end_reason
      FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,ended_at timestamptz,ended_by uuid,end_reason text) WHERE x.id=r.id AND x.ended_at IS NULL`, [list])).rowCount ?? 0;
  }

  const taken = (list: TakenAway[]) => json(list.map(row => ({ ...row, by: actor(row.by) })));
  // The private worker then switches its sign-in off.
  const stopped = (await db.query<{ id: string }>("SELECT id FROM machine_identities WHERE id=ANY($1::uuid[]) AND status IN ('requested','approved') ORDER BY id FOR UPDATE", [access.machines])).rows;
  for (const row of stopped) await stopIdentity(db, row.id, operator, 'stopped_by_operator');
  changes.machinesStopped = stopped.length;
  changes.machinePermissionsEnded = (await db.query(`UPDATE machine_app_permissions p SET status='ended',ended_side=r.ended_side,ended_by=r.ended_by,ended_at=r.ended_at
    FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,ended_at timestamptz,ended_by uuid,ended_side text) WHERE p.id=r.id AND p.status<>'ended'`,
  [json(access.machinePermissions.map(row => ({ ...row, ended_by: row.ended_by && actor(row.ended_by) })))])).rowCount ?? 0;

  // A removed key may be in the wrong hands, so it goes even when the app then has none. The new revision makes the worker copy the change.
  const keys = (await db.query<{ application_id: string }>(`UPDATE application_keys k SET removed_by=r.by,removed_at=r.at FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,at timestamptz,by uuid)
    WHERE k.id=r.id AND k.removed_at IS NULL RETURNING k.application_id`, [taken(access.applicationKeys)])).rows;
  const apps = [...new Set(keys.map(row => row.application_id))].sort();
  await db.query('UPDATE application_key_settings SET revision=revision+1,attempts=0,next_attempt_at=clock_timestamp(),last_error=NULL WHERE application_id=ANY($1::uuid[])', [apps]);
  for (const row of (await db.query<{ application_id: string }>(`SELECT s.application_id FROM application_key_settings s WHERE s.application_id=ANY($1::uuid[]) AND s.required
    AND NOT EXISTS(SELECT 1 FROM application_keys k WHERE k.application_id=s.application_id AND k.removed_at IS NULL) ORDER BY 1`, [apps])).rows) {
    attention.push({ kind: 'app_without_key', applicationId: row.application_id });
  }
  changes.keysRemoved = keys.length + ((await db.query(`UPDATE staff_import_keys k SET revoked_at=r.at,revoked_by=r.by
    FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,at timestamptz,by uuid) WHERE k.id=r.id AND k.revoked_at IS NULL`, [taken(access.staffImportKeys)])).rowCount ?? 0);

  // Suspending an app also changes the sign-in service, so a person does it in the console.
  for (const row of (await db.query<{ id: string }>("SELECT id FROM applications WHERE id=ANY($1::uuid[]) AND status='active' ORDER BY id", [access.suspendedApplications])).rows) {
    attention.push({ kind: 'suspended_app', applicationId: row.id });
  }
  return { changes, attention };
}
