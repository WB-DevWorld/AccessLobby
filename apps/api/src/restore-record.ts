import type { Pool, PoolClient } from 'pg';
import { suspendForDeletion } from './account-deletion.js';
import { requestAppSignOut } from './external-session-endings.js';
import { stopRestoredMerge } from './account-merge.js';
import { currentOperatorRole } from './operator-role-status.js';
import { validOperatorReference } from './operators.js';
import { recordStanding } from './organization-suspension.js';
import { validId } from './organizations.js';
import { accessActors, noAccessChanges, repeatEndedAccess, takeEndedAccess, validEndedAccess, type AccessAttention, type AccessChanges, type EndedAccess } from './restore-record-access.js';

/**
 * RST-002, RST-003. A backup brings back permissions that people stopped, and accounts
 * they had deleted, after it was taken. Before the damaged database is replaced,
 * `takeRestoreRecord` writes down every stop it holds. `applyRestoreRecord` then
 * repeats the ones the restored database does not know. It only ever takes
 * access away, never gives any, and running it twice changes nothing more.
 *
 * The record holds IDs, dates and references: no name, email address or secret.
 */
export const restoreRecordContract = 'accesslobby.restore-record.v0.2' as const;
/** What the release before wrote: without removed members and ended access. */
const earlierContract = 'accesslobby.restore-record.v0.1';

export class RestoreRecordError extends Error { constructor(readonly code: string) { super(code); } }
const fail = (code: string): never => { throw new RestoreRecordError(code); };

/** Dates stay text, because a JavaScript date drops the microseconds that tell two decisions apart. */
interface StoppedSharing { person_id: string; application_id: string; purpose_code: string; decided_at: string }
interface StoppedOrganization { organization_id: string; application_id: string; purpose_code: string; decided_by: string; decided_at: string }
interface StoppedAgent { id: string; ended_at: string; end_reason: string }
interface SuspendedPerson { id: string; status_version: number; status_change_reference: string | null; status_changed_by: string | null }
interface MergedAccounts { id: string; status: 'proving' | 'joined' | 'waiting' | 'merged' | 'finished' | 'stopped' | 'undone'; closing_person_id: string | null }
interface SuspendedOrganization { organization_id: string; version: string; reason: string; reference: string; changed_by: string }
interface DeletionRequest { id: string; person_id: string; status: 'requested' | 'cancelled' | 'completed' | 'declined'; requested_at: string; closed_at: string | null; closed_by: string | null; reference: string | null }
export interface RestoreRecord {
  contract: typeof restoreRecordContract | typeof earlierContract; takenAt: string;
  /** Missing only in a record of the release before. */
  access?: EndedAccess;
  /** Missing in a record from before accounts could be joined (MRG-001). */
  merges?: MergedAccounts[];
  /** ORG-003. Missing in a record of a release before migration 097. */
  suspendedOrganizations?: SuspendedOrganization[];
  /** People who want emails about requests for their apps (NOTE-002), by ID. Missing in a record of an earlier release. */
  requestEmails?: string[];
  sharing: StoppedSharing[]; organizations: StoppedOrganization[]; agents: StoppedAgent[]; suspended: SuspendedPerson[]; deletions: DeletionRequest[];
}
const lists = ['sharing', 'organizations', 'agents', 'suspended', 'deletions'] as const;

/** Every stop in this database, from one moment. Reads only. */
export async function takeRestoreRecord(pool: Pool): Promise<RestoreRecord> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = async <T>(sql: string) => (await db.query<{ list: T[] }>(`SELECT coalesce(json_agg(row_to_json(t)),'[]') AS list FROM (${sql}) t`)).rows[0]!.list;
    const taken = (await db.query<{ at: string }>("SELECT to_json(now())#>>'{}' AS at")).rows[0]!.at;
    const record: RestoreRecord = { contract: restoreRecordContract, takenAt: taken,
      sharing: await rows(`SELECT person_id,application_id,purpose_code,decided_at FROM (SELECT DISTINCT ON (person_id,application_id,purpose_code) *
        FROM sharing_decisions ORDER BY person_id,application_id,purpose_code,version DESC) d WHERE choice<>'allowed'`),
      organizations: await rows(`SELECT organization_id,application_id,purpose_code,decided_by,decided_at FROM (SELECT DISTINCT ON (organization_id,application_id,purpose_code) *
        FROM organization_sharing_decisions ORDER BY organization_id,application_id,purpose_code,version DESC) d WHERE choice<>'allowed'`),
      agents: await rows('SELECT id,ended_at,end_reason FROM person_agent_permissions WHERE ended_at IS NOT NULL'),
      // An account closed by a merge is left out: the backup may not hold the other half, and the person would then have neither account.
      suspended: await rows(`SELECT id,status_version,status_change_reference,status_changed_by FROM persons p WHERE status='suspended'
        AND NOT EXISTS(SELECT 1 FROM account_merges g WHERE g.closing_person_id=p.id AND g.status IN ('merged','finished') AND g.closed_status_version=p.status_version)`),
      merges: await rows('SELECT id,status,closing_person_id FROM account_merges ORDER BY created_at,id'),
      // Oldest first, so an earlier request of the same person is closed before a later one is put back.
      deletions: await rows('SELECT id,person_id,status,requested_at,closed_at,closed_by,reference FROM account_deletion_requests ORDER BY requested_at,id'),
      access: await takeEndedAccess(rows),
      suspendedOrganizations: await rows(`SELECT o.id AS organization_id,c.version::text AS version,c.reason,c.reference,c.changed_by FROM organizations o
        JOIN LATERAL (SELECT * FROM organization_standing_changes WHERE organization_id=o.id ORDER BY version DESC LIMIT 1) c ON c.status='suspended' WHERE o.status='suspended'`),
      requestEmails: (await rows<{ person_id: string }>('SELECT person_id FROM application_request_emails')).map(row => row.person_id) };
    await db.query('COMMIT');
    return record;
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}

export function parseRestoreRecord(text: string): RestoreRecord {
  let value: unknown;
  // A file that was cut short is not valid JSON, so it is refused here.
  try { value = JSON.parse(text); } catch { return fail('invalid_restore_record'); }
  const record = value as RestoreRecord | null;
  if (!record || typeof record !== 'object' || ![restoreRecordContract, earlierContract].includes(record.contract) || !Number.isFinite(Date.parse(record.takenAt)) ||
      lists.some(name => !Array.isArray(record[name])) || (record.merges !== undefined && !Array.isArray(record.merges)) ||
      (record.suspendedOrganizations !== undefined && !Array.isArray(record.suspendedOrganizations)) ||
      (record.requestEmails !== undefined && (!Array.isArray(record.requestEmails) || !record.requestEmails.every(validId))) ||
      (record.contract === earlierContract ? record.access !== undefined : !validEndedAccess(record.access))) return fail('invalid_restore_record');
  return record;
}

export interface RestoreResult {
  contract: typeof restoreRecordContract; takenAt: string; applied: boolean;
  /** What was repeated, or would be. */
  changes: { sharingStopped: number; organizationSharingStopped: number; agentPermissionsEnded: number; peopleSuspended: number; organizationsSuspended: number; deletionRequestsAdded: number; deletionRequestsClosed: number; requestEmailsStopped: number; mergesStopped: number } & AccessChanges;
  /** False for a record of the release before: compare memberships, access, operator roles and keys by hand. */
  accessIncluded: boolean;
  /** False for a record without suspended organizations: compare those by hand. */
  suspendedOrganizationsIncluded: boolean;
  /** Accounts made after the backup are gone with it, and so is everything about them. */
  peopleNotInBackup: number;
  /** Left as they are, for a person to decide. */
  needsAttention: ({ kind: 'current_operator' | 'other_open_request' | 'merge_to_repeat' | 'merge_undone'; personId: string; deletionRequestId: string | null } | AccessAttention)[];
}
export interface RestoreOptions { operator: string; reference: string; apply: boolean }

/** Repeats the record in one transaction. Without `apply` it does the same work and takes it back, so the counts are exact. */
export async function applyRestoreRecord(pool: Pool, record: RestoreRecord, options: RestoreOptions): Promise<RestoreResult> {
  if (!validId(options.operator) || !validOperatorReference(options.reference)) return fail('invalid_restore_options');
  const { reference } = options, operator = options.operator.toLowerCase();
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    if (!(await db.query(`SELECT 1 FROM persons p JOIN platform_operator_roles r ON r.person_id=p.id AND r.role='identity_operator' AND ${currentOperatorRole('r')}
      WHERE p.id=$1 AND p.status='active' FOR SHARE OF p`, [operator])).rowCount) return fail('identity_operator_required');
    const { access } = record;
    // The backup may give the role back to somebody who had lost it.
    if (access?.operatorRoles.some(row => row.person_id === operator && row.role === 'identity_operator')) return fail('identity_operator_required');
    const result: RestoreResult = { contract: restoreRecordContract, takenAt: record.takenAt, applied: options.apply, accessIncluded: access !== undefined,
      suspendedOrganizationsIncluded: record.suspendedOrganizations !== undefined,
      changes: { sharingStopped: 0, organizationSharingStopped: 0, agentPermissionsEnded: 0, peopleSuspended: 0, organizationsSuspended: 0, deletionRequestsAdded: 0, deletionRequestsClosed: 0, requestEmailsStopped: 0, mergesStopped: 0, ...noAccessChanges() },
      peopleNotInBackup: 0, needsAttention: [] };
    const people = new Set((await db.query<{ id: string }>('SELECT id FROM persons WHERE id=ANY($1::uuid[])',
      [[...new Set([...record.sharing.map(row => row.person_id), ...record.suspended.map(row => row.id), ...record.deletions.flatMap(row => [row.person_id, ...(row.closed_by ? [row.closed_by] : [])]),
        ...record.suspended.flatMap(row => row.status_changed_by ?? []), ...record.organizations.map(row => row.decided_by), ...(record.suspendedOrganizations ?? []).map(row => row.changed_by), ...(access ? accessActors(access) : [])])]])).rows.map(row => row.id));
    /** The record's own actor, or the operator doing the restore when that account is newer than the backup. */
    const actor = (id: string | null) => id && people.has(id) ? id : operator;
    result.peopleNotInBackup = new Set([...record.sharing.map(row => row.person_id), ...record.suspended.map(row => row.id), ...record.deletions.map(row => row.person_id)]
      .filter(id => !people.has(id))).size;

    await stopSharing(db, record, result);
    await stopOrganizations(db, record, result, actor);
    result.changes.agentPermissionsEnded = (await db.query(`UPDATE person_agent_permissions p SET ended_at=r.ended_at,end_reason=r.end_reason
      FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,ended_at timestamptz,end_reason text) WHERE p.id=r.id AND p.ended_at IS NULL`, [JSON.stringify(record.agents)])).rowCount ?? 0;
    // Whoever turned these emails off after the backup must not get them again, and their address goes.
    if (record.requestEmails) result.changes.requestEmailsStopped = (await db.query('DELETE FROM application_request_emails WHERE person_id<>ALL($1::uuid[])', [record.requestEmails])).rowCount ?? 0;
    if (access) {
      const repeated = await repeatEndedAccess(db, access, record.takenAt, operator, reference, actor);
      Object.assign(result.changes, repeated.changes); result.needsAttention.push(...repeated.attention);
    }
    await stopMerges(db, record, result);
    await suspendPeople(db, record, result, actor, reference);
    await suspendOrganizations(db, record, result, actor);
    await repeatDeletions(db, record, result, actor, reference);

    if (Object.values(result.changes).some(Boolean)) await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES($1,'platform.restore_record_applied','restore_record',$2,$3)`, [operator, record.takenAt, reference]);
    await db.query(options.apply ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}

/** Compares with the newest decision here: only a permission that stands, and is older than the stop, ends. The words shown stay those of the permission. */
async function stopSharing(db: PoolClient, record: RestoreRecord, result: RestoreResult) {
  const added = (await db.query<{ person_id: string; application_id: string }>(`INSERT INTO sharing_decisions(person_id,application_id,purpose_code,version,request_id,choice,wording,language,decided_at)
    SELECT d.person_id,d.application_id,d.purpose_code,d.version+1,d.request_id,'withdrawn',d.wording,d.language,r.decided_at
    FROM jsonb_to_recordset($1::jsonb) AS r(person_id uuid,application_id uuid,purpose_code text,decided_at timestamptz)
    JOIN sharing_decisions d ON d.person_id=r.person_id AND d.application_id=r.application_id AND d.purpose_code=r.purpose_code
    WHERE d.choice='allowed' AND d.decided_at<r.decided_at AND NOT EXISTS(SELECT 1 FROM sharing_decisions n WHERE n.person_id=d.person_id
      AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version>d.version)
    RETURNING person_id,application_id`, [JSON.stringify(record.sharing)])).rows;
  for (const row of added) await requestAppSignOut(db, row.person_id, row.application_id);
  result.changes.sharingStopped = added.length;
}

async function stopOrganizations(db: PoolClient, record: RestoreRecord, result: RestoreResult, actor: (id: string | null) => string) {
  const stops = record.organizations.map(row => ({ ...row, decided_by: actor(row.decided_by) }));
  const added = (await db.query<{ organization_id: string; application_id: string; purpose_code: string }>(`INSERT INTO organization_sharing_decisions(organization_id,application_id,purpose_code,version,request_id,installation_id,choice,wording,decided_by,decided_at)
    SELECT d.organization_id,d.application_id,d.purpose_code,d.version+1,d.request_id,d.installation_id,'withdrawn',d.wording,r.decided_by,r.decided_at
    FROM jsonb_to_recordset($1::jsonb) AS r(organization_id uuid,application_id uuid,purpose_code text,decided_by uuid,decided_at timestamptz)
    JOIN organization_sharing_decisions d ON d.organization_id=r.organization_id AND d.application_id=r.application_id AND d.purpose_code=r.purpose_code
    WHERE d.choice='allowed' AND d.decided_at<r.decided_at AND NOT EXISTS(SELECT 1 FROM organization_sharing_decisions n WHERE n.organization_id=d.organization_id
      AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version>d.version)
    RETURNING organization_id,application_id,purpose_code`, [JSON.stringify(stops)])).rows;
  // As when an organization stops by itself: members who shared it are signed out of the app.
  for (const row of added) {
    const members = (await db.query<{ person_id: string }>(`SELECT d.person_id FROM sharing_decisions d WHERE d.share_organization_id=$1 AND d.application_id=$2 AND d.purpose_code=$3
      AND NOT EXISTS(SELECT 1 FROM sharing_decisions n WHERE n.person_id=d.person_id AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version>d.version)`,
    [row.organization_id, row.application_id, row.purpose_code])).rows;
    for (const member of members) await requestAppSignOut(db, member.person_id, row.application_id);
  }
  result.changes.organizationSharingStopped = added.length;
}

const currentOperator = async (db: PoolClient, personId: string) =>
  (await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()}`, [personId])).rowCount !== 0;

/** A higher version here means the account changed again since, so it is left alone. */
async function suspendPeople(db: PoolClient, record: RestoreRecord, result: RestoreResult, actor: (id: string | null) => string, reference: string) {
  const due = new Set((await db.query<{ id: string }>(`SELECT p.id FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,status_version bigint) JOIN persons p ON p.id=r.id
    WHERE p.status='active' AND p.status_version<r.status_version ORDER BY p.id FOR UPDATE OF p`, [JSON.stringify(record.suspended)])).rows.map(row => row.id));
  for (const row of record.suspended.filter(item => due.has(item.id))) {
    // The backup may give back a role that was taken away before the suspension. That needs a person to look.
    if (await currentOperator(db, row.id)) { result.needsAttention.push({ kind: 'current_operator', personId: row.id, deletionRequestId: null }); continue; }
    const why = row.status_change_reference ?? reference, who = actor(row.status_changed_by);
    await db.query(`UPDATE persons SET status='suspended',status_version=$4,session_not_before=GREATEST(session_not_before,floor(extract(epoch FROM clock_timestamp()))::bigint+1),
      status_change_reference=$2,status_changed_by=$3,updated_at=now() WHERE id=$1`, [row.id, why, who, row.status_version]);
    await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,'person.suspended','person',$2,$3)`, [who, row.id, why]);
    await db.query('DELETE FROM peer_session_receipts WHERE person_id=$1', [row.id]);
    result.changes.peopleSuspended += 1;
  }
}

/** MRG-001. A merge that waits here may have been stopped since, and its warnings are old. It never goes on by itself after a
 * restore, unless the record says that it was still waiting. One that was completed or undone since needs a person to look. */
async function stopMerges(db: PoolClient, record: RestoreRecord, result: RestoreResult) {
  const known = new Map((record.merges ?? []).map(row => [row.id, row]));
  const open = (await db.query<{ id: string; status: MergedAccounts['status']; closing_person_id: string | null }>(
    'SELECT id,status,closing_person_id FROM account_merges WHERE ended_at IS NULL ORDER BY id')).rows;
  for (const row of open) {
    const then = known.get(row.id)?.status;
    if (row.status === 'merged') {
      if (then === 'undone') result.needsAttention.push({ kind: 'merge_undone', personId: row.closing_person_id!, deletionRequestId: null });
      continue;
    }
    if (then === row.status) continue;
    await db.query('SELECT 1 FROM persons p JOIN account_merges g ON p.id IN (g.first_person_id,g.second_person_id) WHERE g.id=$1 ORDER BY p.id FOR UPDATE OF p', [row.id]);
    if (await stopRestoredMerge(db, row.id)) result.changes.mergesStopped += 1;
  }
  const completed = (record.merges ?? []).filter(row => row.status === 'merged' || row.status === 'finished');
  const here = new Set((await db.query<{ id: string }>("SELECT id FROM account_merges WHERE id=ANY($1::uuid[]) AND status IN ('merged','finished')", [completed.map(row => row.id)])).rows.map(row => row.id));
  for (const row of completed.filter(item => !here.has(item.id))) result.needsAttention.push({ kind: 'merge_to_repeat', personId: row.closing_person_id!, deletionRequestId: null });
}

/** A later decision here, in either direction, has the same or a higher version and stands. */
async function suspendOrganizations(db: PoolClient, record: RestoreRecord, result: RestoreResult, actor: (id: string | null) => string) {
  for (const row of record.suspendedOrganizations ?? []) {
    const here = (await db.query<{ status: string; frozen: boolean }>('SELECT status,owners_frozen_at IS NOT NULL AS frozen FROM organizations WHERE id=$1 FOR UPDATE', [row.organization_id])).rows[0];
    // OWN-006: a frozen organization can be suspended too.
    if (!here || (here.status !== 'active' && !here.frozen) || (await db.query('SELECT 1 FROM organization_standing_changes WHERE organization_id=$1 AND version>=$2::bigint LIMIT 1',
      [row.organization_id, row.version])).rowCount) continue;
    await recordStanding(db, { organizationId: row.organization_id, version: row.version, status: 'suspended', reason: row.reason,
      reference: row.reference, changedBy: actor(row.changed_by) });
    result.changes.organizationsSuspended += 1;
  }
}

/** A completed request closes the account again. The sign-in account came back too, so its removal waits in the console as not confirmed. */
async function repeatDeletions(db: PoolClient, record: RestoreRecord, result: RestoreResult, actor: (id: string | null) => string, reference: string) {
  for (const row of record.deletions) {
    const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR UPDATE', [row.person_id])).rows[0];
    if (!person) continue;
    const here = (await db.query<{ status: string }>('SELECT status FROM account_deletion_requests WHERE id=$1 FOR UPDATE', [row.id])).rows[0];
    if (here && (here.status !== 'requested' || row.status === 'requested')) continue;
    if (!here) {
      if ((await db.query("SELECT 1 FROM account_deletion_requests WHERE person_id=$1 AND status='requested'", [row.person_id])).rowCount) {
        result.needsAttention.push({ kind: 'other_open_request', personId: row.person_id, deletionRequestId: row.id }); continue;
      }
      await db.query("INSERT INTO account_deletion_requests(id,person_id,status,requested_at) VALUES($1,$2,'requested',$3)", [row.id, row.person_id, row.requested_at]);
      result.changes.deletionRequestsAdded += 1;
      if (row.status === 'requested') continue;
    }
    const decided = row.status !== 'cancelled', who = actor(row.closed_by), why = row.reference ?? reference;
    if (row.status === 'completed') {
      if (await currentOperator(db, row.person_id)) { result.needsAttention.push({ kind: 'current_operator', personId: row.person_id, deletionRequestId: row.id }); continue; }
      await suspendForDeletion(db, row.person_id, person.status, who, why);
    }
    await db.query('UPDATE account_deletion_requests SET status=$2,closed_at=$3,closed_by=$4,reference=$5 WHERE id=$1',
      [row.id, row.status, row.closed_at, decided ? who : null, decided ? why : null]);
    if (decided) await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'deletion_request',$3,$4)`,
      [who, `account.deletion_${row.status}`, row.id, why]);
    result.changes.deletionRequestsClosed += 1;
  }
}
