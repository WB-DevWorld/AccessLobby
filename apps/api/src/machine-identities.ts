import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { lockApplicationOwnerReadClient } from './application-owner-read.js';
import { lockCurrentReviewer } from './application-reviews.js';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { validId } from './organizations.js';

export const machineIdentitiesContract = 'accesslobby.machine-identities.v0.1' as const;
export const adminMachineIdentitiesContract = 'accesslobby.admin-machine-identities.v0.1' as const;
export const machineIdentityMaxDays = 365;
export const machineIdentityMaxApplications = 20;
/** Requested and approved identities one owner may have at a time. */
export const machineIdentityMaxOpen = 20;
const listLimit = 100;
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));

export type MachineIdentityStatus = 'requested' | 'approved' | 'rejected' | 'stopped';
/** `approved` is the only state in which an identity may act. The others say why it may not. */
export type MachineIdentityState = MachineIdentityStatus | 'expired' | 'owner_unavailable' | 'responsible_person_needed' | 'no_app_available';

/**
 * SQL for an app row `a` that identity `m` may use now: it is active and still
 * has the same owner. An app that moves to another owner drops out by itself.
 */
export const usableApplication = `a.status='active' AND a.owner_organization_id IS NOT DISTINCT FROM m.owner_organization_id
  AND (m.owner_organization_id IS NOT NULL OR a.owner_person_id=m.owner_person_id)`;

/**
 * MID-003. SQL for a permission row `g` that lets an identity use another
 * owner's app `a` now: that owner said yes, still owns the app and is active,
 * and the end date has not passed.
 */
export const permittedApplication = `g.status='approved' AND g.expires_at>clock_timestamp() AND a.status='active'
  AND a.owner_organization_id IS NOT DISTINCT FROM g.app_owner_organization_id
  AND (g.app_owner_organization_id IS NOT NULL OR a.owner_person_id=g.app_owner_person_id)
  AND (g.app_owner_organization_id IS NULL OR EXISTS(SELECT 1 FROM organizations q WHERE q.id=g.app_owner_organization_id AND q.status='active'))
  AND (g.app_owner_person_id IS NULL OR EXISTS(SELECT 1 FROM persons q WHERE q.id=g.app_owner_person_id AND q.status='active'))`;

/**
 * MID-001. The current state of identity `m`, worked out from the live records
 * on every read, so a suspended owner, a departed responsible person or a
 * passed end date takes effect at once and needs no clean-up job.
 */
const stateFor = (status: string) => `CASE
  WHEN ${status} IN ('stopped','rejected') THEN ${status}
  WHEN m.expires_at<=clock_timestamp() THEN 'expired'
  WHEN ${status}='requested' THEN 'requested'
  WHEN m.owner_organization_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organizations o WHERE o.id=m.owner_organization_id AND o.status='active') THEN 'owner_unavailable'
  WHEN m.owner_person_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM persons p WHERE p.id=m.owner_person_id AND p.status='active') THEN 'owner_unavailable'
  WHEN m.owner_organization_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_memberships r JOIN persons p ON p.id=r.person_id
    WHERE r.organization_id=m.owner_organization_id AND r.person_id=m.responsible_person_id AND r.status='active'
      AND r.role IN ('owner','administrator') AND p.status='active') THEN 'responsible_person_needed'
  WHEN NOT EXISTS(SELECT 1 FROM machine_identity_applications x JOIN applications a ON a.id=x.application_id
    WHERE x.machine_identity_id=m.id AND ${usableApplication})
    AND NOT EXISTS(SELECT 1 FROM machine_app_permissions g JOIN applications a ON a.id=g.application_id
    WHERE g.machine_identity_id=m.id AND ${permittedApplication})
    AND NOT EXISTS(SELECT 1 FROM machine_app_requesters r WHERE r.machine_identity_id=m.id) THEN 'no_app_available'
  ELSE ${status} END`;
export const machineIdentityState = stateFor('m.status');

/** `allowed` is the only state in which the app may be used. `paused`: the app or its owner is not available, or changed. */
export type MachineAppPermissionState = 'requested' | 'allowed' | 'paused' | 'expired' | 'refused' | 'ended';
export const machineAppPermissionState = `CASE WHEN g.status<>'approved' THEN g.status WHEN g.expires_at<=clock_timestamp() THEN 'expired'
  WHEN ${permittedApplication} THEN 'allowed' ELSE 'paused' END`;

interface MachineIdentityRow {
  id: string; kind: 'service' | 'ai_agent'; name: string; purpose: string;
  owner_person_id: string | null; owner_organization_id: string | null; organization_name: string | null;
  created_by: string; responsible_person_id: string; created_at: Date; expires_at: Date;
  status: MachineIdentityStatus; state: MachineIdentityState; version: number;
  decided_at: Date | null; stopped_at: Date | null; approvable: boolean;
  applications: { id: string; name: string; access: 'read' | 'write'; available: boolean }[];
  other_applications: { id: string; clientId: string; name: string; access: 'read' | 'write'; state: MachineAppPermissionState; expiresAt: string | null }[];
  requests_apps: boolean;
  sign_in: { status: 'waiting' | 'ready' | 'failed' | 'closed'; keyId: string; problem: string | null } | null;
}
const selection = `SELECT m.*,(SELECT name FROM organizations o WHERE o.id=m.owner_organization_id) AS organization_name,
  ${machineIdentityState} AS state,
  EXISTS(SELECT 1 FROM machine_app_requesters r WHERE r.machine_identity_id=m.id) AS requests_apps,
  (${stateFor("'approved'")}) IN ('approved','no_app_available') AS approvable,
  coalesce((SELECT json_agg(json_build_object('id',a.id,'name',a.name,'access',x.access,'available',(${usableApplication})) ORDER BY a.name,a.id)
    FROM machine_identity_applications x JOIN applications a ON a.id=x.application_id WHERE x.machine_identity_id=m.id),'[]') AS applications,
  coalesce((SELECT json_agg(json_build_object('id',g.id,'clientId',a.client_id,'name',a.name,'access',coalesce(g.access,g.requested_access),
      'state',${machineAppPermissionState},'expiresAt',g.expires_at) ORDER BY g.requested_at DESC,g.id)
    FROM (SELECT DISTINCT ON (application_id) * FROM machine_app_permissions WHERE machine_identity_id=m.id ORDER BY application_id,requested_at DESC,id) g
    JOIN applications a ON a.id=g.application_id),'[]') AS other_applications,
  (SELECT json_build_object('status',s.status,'keyId',s.key_id,'problem',s.last_error)
    FROM machine_identity_sign_in s WHERE s.machine_identity_id=m.id) AS sign_in
  FROM machine_identities m`;
const view = (row: MachineIdentityRow) => ({ id: row.id, kind: row.kind, name: row.name, purpose: row.purpose,
  owner: row.owner_organization_id ? { type: 'organization' as const, id: row.owner_organization_id, name: row.organization_name }
    : { type: 'person' as const, id: row.owner_person_id! },
  responsiblePersonId: row.responsible_person_id, state: row.state, version: row.version,
  createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(),
  decidedAt: row.decided_at?.toISOString() ?? null, stoppedAt: row.stopped_at?.toISOString() ?? null,
  applications: row.applications,
  // PLT-001: it may ask for the sign-in of new apps of its organization.
  requestsApps: row.requests_apps,
  // MID-003: apps of other owners it asked for, the newest answer for each.
  otherApplications: row.other_applications.map(item => ({ ...item, expiresAt: item.expiresAt && new Date(item.expiresAt).toISOString() })),
  // MID-002: null until its owner registers a public key.
  signIn: row.sign_in ? { clientId: `machine-${row.id}`, ...row.sign_in } : null });

const text = (value: unknown, minimum: number, maximum: number): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  // Control and invisible direction characters could disguise a name to a reviewer.
  return trimmed.length >= minimum && trimmed.length <= maximum && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(trimmed) ? trimmed : null;
};

export interface MachineIdentityRequest {
  kind: 'service' | 'ai_agent'; name: string; purpose: string; organizationId: string | null; days: number;
  applications: { id: string; access: 'read' | 'write' }[]; requestsApps: boolean;
}
export function parseMachineIdentityRequest(input: unknown): MachineIdentityRequest {
  const invalid = () => fail(400, 'invalid_machine_identity');
  // PLT-001: `requestsApps` came later, so callers may leave it out.
  const keys = ['kind', 'name', 'purpose', 'organizationId', 'days', 'applications'];
  if (!exactly(input, record(input) && 'requestsApps' in input ? [...keys, 'requestsApps'] : keys)) return invalid();
  const requestsApps = input.requestsApps ?? false;
  if (typeof requestsApps !== 'boolean' || (requestsApps && (input.kind !== 'service' || input.organizationId === null))) return invalid();
  const name = text(input.name, 2, 80), purpose = text(input.purpose, 10, 500);
  if ((input.kind !== 'service' && input.kind !== 'ai_agent') || !name || !purpose ||
      (input.organizationId !== null && !validId(input.organizationId)) ||
      !Number.isSafeInteger(input.days) || (input.days as number) < 1 || (input.days as number) > machineIdentityMaxDays ||
      !Array.isArray(input.applications) || (!input.applications.length && input.organizationId === null) || input.applications.length > machineIdentityMaxApplications) return invalid();
  const applications = input.applications.map((item: unknown) => {
    if (!exactly(item, ['id', 'access']) || !validId(item.id) || (item.access !== 'read' && item.access !== 'write')) return invalid();
    return { id: item.id.toLowerCase(), access: item.access as 'read' | 'write' };
  });
  if (new Set(applications.map(item => item.id)).size !== applications.length) return invalid();
  return { kind: input.kind, name, purpose, days: input.days as number, applications, requestsApps,
    organizationId: input.organizationId === null ? null : (input.organizationId as string).toLowerCase() };
}

/** Call after the change: the event carries the identity's new version. */
async function event(db: PoolClient, id: string, actor: string, action: string) {
  await db.query(`INSERT INTO machine_identity_events(machine_identity_id,actor_person_id,action,version)
    SELECT id,$2,$3,version FROM machine_identities WHERE id=$1`, [id, actor, action]);
}

/**
 * MID-001. The owner's side. A personal identity belongs to one person; an
 * organization's is managed by its current owners and administrators, exactly
 * like the organization's apps. Reading or changing one needs the person's own
 * current first-party browser session.
 */
export class MachineIdentityStore extends AccountSessionsStore {
  constructor(private readonly identityPool: Pool) { super(identityPool); }

  protected async inTransaction<T>(actor: AuthenticatedSubject, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.identityPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const result = await work(db);
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** Identity row, then its organization, then the person: the shared lock order. */
  protected async managed(db: PoolClient, personId: string, actor: AuthenticatedSubject, id: unknown, lock: 'SHARE' | 'UPDATE') {
    const missing = () => fail(404, 'machine_identity_not_found');
    if (!validId(personId) || !validId(id)) return missing();
    const row = (await db.query<{ id: string; owner_person_id: string | null; owner_organization_id: string | null;
      responsible_person_id: string; status: MachineIdentityStatus; version: number }>(`SELECT id,owner_person_id,owner_organization_id,responsible_person_id,status,version
      FROM machine_identities m WHERE id=$1 AND ${managedApplicationPredicate('m', '$2')} FOR ${lock}`, [id, personId])).rows[0];
    if (!row || !await lockApplicationManager(db, { owner_person_id: row.owner_person_id ?? '', owner_organization_id: row.owner_organization_id }, personId)) return missing();
    await this.person(db, personId, actor, 'share');
    return row;
  }

  protected async read(db: PoolClient, id: string) {
    return view((await db.query<MachineIdentityRow>(`${selection} WHERE m.id=$1`, [id])).rows[0]!);
  }

  /** A change that is not a decision or a stop: a new version, with its history event. */
  protected async changed(db: PoolClient, id: string, actor: string, action: 'key_set') {
    await db.query('UPDATE machine_identities SET version=version+1 WHERE id=$1', [id]);
    await event(db, id, actor, action);
  }

  async identities(personId: string, actor: AuthenticatedSubject) {
    return this.inTransaction(actor, async db => {
      await this.person(db, personId, actor, 'share');
      const rows = (await db.query<MachineIdentityRow>(`${selection} WHERE ${managedApplicationPredicate('m', '$1')}
        ORDER BY (m.status IN ('requested','approved')) DESC,m.created_at DESC,m.id LIMIT $2`, [personId, listLimit + 1])).rows;
      // Who the person may register one for, with that owner's apps: the form needs both, in one call.
      const owners = (await db.query<{ id: string | null; name: string | null; applications: { id: string; name: string }[] }>(`WITH owners AS (
          SELECT NULL::uuid AS id,NULL::text AS name UNION ALL SELECT o.id,o.name FROM organizations o JOIN organization_memberships r ON r.organization_id=o.id
            WHERE r.person_id=$1 AND r.status='active' AND r.role IN ('owner','administrator') AND o.status='active')
        SELECT w.id,w.name,coalesce((SELECT json_agg(json_build_object('id',a.id,'name',a.name) ORDER BY a.name,a.id) FROM (SELECT id,name FROM applications
          WHERE status IN ('requested','active') AND owner_organization_id IS NOT DISTINCT FROM w.id AND (w.id IS NOT NULL OR owner_person_id=$1)
          ORDER BY name,id LIMIT $2) a),'[]') AS applications FROM owners w ORDER BY w.id IS NOT NULL,w.name,w.id LIMIT $2`, [personId, listLimit])).rows;
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, owners: owners.map(row => ({ organizationId: row.id, name: row.name, applications: row.applications })), truncated: rows.length > listLimit, identities: rows.slice(0, listLimit).map(view) };
    });
  }

  async detail(personId: string, actor: AuthenticatedSubject, id: unknown) {
    return this.inTransaction(actor, async db => {
      const row = await this.managed(db, personId, actor, id, 'SHARE');
      const identity = await this.read(db, row.id);
      const events = (await db.query<{ action: string; actor_person_id: string; occurred_at: Date }>(`SELECT action,actor_person_id,occurred_at
        FROM machine_identity_events WHERE machine_identity_id=$1 ORDER BY version DESC LIMIT $2`, [row.id, listLimit])).rows;
      return { contract: machineIdentitiesContract, identity,
        // An operator's person ID is not shown to owners; their decision is.
        history: events.map(item => ({ action: item.action, occurredAt: item.occurred_at.toISOString(),
          actorPersonId: ['approved', 'rejected', 'stopped_by_operator'].includes(item.action) ? null : item.actor_person_id })) };
    });
  }

  async create(personId: string, actor: AuthenticatedSubject, input: unknown) {
    const request = parseMachineIdentityRequest(input);
    return this.inTransaction(actor, async db => {
      const owner = { owner_person_id: personId.toLowerCase(), owner_organization_id: request.organizationId };
      const ids = request.applications.map(item => item.id);
      // Only apps this same owner already has: no authority over anyone else's app is created here.
      const apps = await db.query(`SELECT id FROM applications WHERE id=ANY($1::uuid[]) AND status IN ('requested','active')
        AND owner_organization_id IS NOT DISTINCT FROM $2::uuid AND ($2::uuid IS NOT NULL OR owner_person_id=$3) ORDER BY id FOR SHARE`,
      [ids, request.organizationId, personId]);
      if (!await lockApplicationManager(db, owner, personId)) return fail(404, 'organization_not_found');
      await this.person(db, personId, actor, 'share');
      if (apps.rowCount !== ids.length) return fail(409, 'machine_identity_app_unavailable');
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['machine-identities', request.organizationId ?? owner.owner_person_id])]);
      const open = (await db.query<{ count: number; named: boolean }>(`SELECT count(*)::int AS count,coalesce(bool_or(lower(name)=lower($3)),false) AS named
        FROM machine_identities WHERE status IN ('requested','approved')
        AND CASE WHEN $1::uuid IS NULL THEN owner_person_id=$2 ELSE owner_organization_id=$1 END`,
      [request.organizationId, personId, request.name])).rows[0]!;
      if (open.named) return fail(409, 'machine_identity_name_in_use');
      if (open.count >= machineIdentityMaxOpen) return fail(409, 'machine_identity_limit_reached');
      const id = randomUUID();
      await db.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_person_id,owner_organization_id,created_by,responsible_person_id,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$7,now(),now()+make_interval(days => $8))`,
      [id, request.kind, request.name, request.purpose, request.organizationId ? null : personId, request.organizationId, personId, request.days]);
      await db.query(`INSERT INTO machine_identity_applications(machine_identity_id,application_id,access)
        SELECT $1,* FROM unnest($2::uuid[],$3::text[])`, [id, ids, request.applications.map(item => item.access)]);
      if (request.requestsApps) await db.query('INSERT INTO machine_app_requesters(machine_identity_id) VALUES($1)', [id]);
      await event(db, id, personId, 'created');
      const identity = await this.read(db, id);
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, identity };
    });
  }

  /** Body `{ "confirm": true }`. Final, and never refused as out of date: this is the stop switch. */
  async stop(personId: string, actor: AuthenticatedSubject, id: unknown, input: unknown) {
    if (!exactly(input, ['confirm']) || input.confirm !== true) return fail(400, 'invalid_machine_identity_stop');
    return this.inTransaction(actor, async db => {
      const row = await this.managed(db, personId, actor, id, 'UPDATE');
      if (row.status === 'rejected') return fail(409, 'machine_identity_closed');
      if (row.status !== 'stopped') await stopIdentity(db, row.id, personId, 'stopped');
      const identity = await this.read(db, row.id);
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, identity, changed: row.status !== 'stopped' };
    });
  }

  /**
   * Body `{ "expectedVersion": n }`. A current owner or administrator of the
   * organization becomes the responsible person. People take responsibility
   * themselves; nobody can be made responsible by someone else.
   */
  async takeResponsibility(personId: string, actor: AuthenticatedSubject, id: unknown, input: unknown) {
    if (!exactly(input, ['expectedVersion']) || !Number.isSafeInteger(input.expectedVersion)) return fail(400, 'invalid_machine_identity_responsibility');
    return this.inTransaction(actor, async db => {
      const row = await this.managed(db, personId, actor, id, 'UPDATE');
      if (row.status !== 'requested' && row.status !== 'approved') return fail(409, 'machine_identity_closed');
      const changed = row.responsible_person_id !== personId.toLowerCase();
      if (changed) {
        if (row.version !== input.expectedVersion) return fail(409, 'machine_identity_changed');
        await db.query('UPDATE machine_identities SET responsible_person_id=$2,version=version+1 WHERE id=$1', [row.id, personId]);
        await event(db, row.id, personId, 'responsibility_taken');
      }
      const identity = await this.read(db, row.id);
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, identity, changed };
    });
  }
}

export async function stopIdentity(db: PoolClient, id: string, actor: string, action: 'stopped' | 'stopped_by_operator') {
  await db.query(`UPDATE machine_identities SET status='stopped',stopped_by=$2,stopped_at=clock_timestamp(),version=version+1 WHERE id=$1`, [id, actor]);
  await event(db, id, actor, action);
}

interface AdminRow extends MachineIdentityRow { decided_by: string | null; decision_reference: string | null }
const adminView = (row: AdminRow) => ({ ...view(row), createdBy: row.created_by, approvable: row.status === 'requested' && row.approvable, decisionReference: row.decision_reference });

/**
 * MID-001. The operator's side: every operator may read; an application
 * reviewer who has no part in the identity approves or rejects it; an
 * application operator can stop any identity.
 */
export class AdminMachineIdentityStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actor: string, query: unknown, auth?: AuthenticatedSubject) {
    const q = record(query) ? query : {};
    const status = q.status ?? 'requested', after = q.after ?? null;
    if (Object.keys(q).some(key => key !== 'status' && key !== 'after') || typeof status !== 'string' ||
        !['requested', 'approved', 'rejected', 'stopped'].includes(status) || (after !== null && !validId(after))) return fail(400, 'invalid_machine_identity_query');
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const rows = (await db.query<AdminRow>(`${selection} WHERE m.status=$1 AND ($2::uuid IS NULL OR m.id>$2) ORDER BY m.id LIMIT $3`,
        [status, after, pageSize + 1])).rows;
      const page = rows.slice(0, pageSize);
      return { contract: adminMachineIdentitiesContract, status, identities: page.map(adminView),
        nextCursor: rows.length > pageSize ? page.at(-1)!.id : null };
    }, auth);
  }

  /** Body `{ "decision": "approved" | "rejected", "reference": "<ticket>", "expectedVersion": n }`. */
  async decide(actor: string, id: unknown, input: unknown, auth?: AuthenticatedSubject) {
    if (!exactly(input, ['decision', 'reference', 'expectedVersion']) || (input.decision !== 'approved' && input.decision !== 'rejected') ||
        !validOperatorReference(input.reference) || !Number.isSafeInteger(input.expectedVersion)) return fail(400, 'invalid_machine_identity_decision');
    const { decision, reference, expectedVersion } = input;
    return this.change(actor, 'review', id, auth, async (db, row) => {
      await lockCurrentReviewer(db, actor, [row.created_by, row.responsible_person_id]);
      const involved = row.created_by === actor.toLowerCase() || row.responsible_person_id === actor.toLowerCase() ||
        (row.owner_organization_id !== null && !!(await db.query(`SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2
          AND status='active'`, [row.owner_organization_id, actor])).rowCount);
      if (involved) return fail(403, 'independent_reviewer_required');
      if (row.status === decision && row.decided_by === actor.toLowerCase() && row.decision_reference === reference) return false;
      if (row.status !== 'requested') return fail(409, 'machine_identity_closed');
      if (row.version !== expectedVersion) return fail(409, 'machine_identity_changed');
      if (decision === 'approved' && !row.approvable) return fail(409, 'machine_identity_not_approvable');
      await db.query(`UPDATE machine_identities SET status=$2,decided_by=$3,decided_at=clock_timestamp(),decision_reference=$4,version=version+1 WHERE id=$1`,
        [row.id, decision, actor, reference]);
      await event(db, row.id, actor, decision);
      return `machine_identity.${decision}`;
    }, reference);
  }

  /** Body `{ "reference": "<ticket>" }`. */
  async stop(actor: string, id: unknown, input: unknown, auth?: AuthenticatedSubject) {
    if (!exactly(input, ['reference']) || !validOperatorReference(input.reference)) return fail(400, 'invalid_machine_identity_stop');
    return this.change(actor, 'activate', id, auth, async (db, row) => {
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='application_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (person?.status !== 'active' || !grant.rowCount) return fail(403, 'operator_access_denied');
      if (row.status === 'stopped') return false;
      if (row.status === 'rejected') return fail(409, 'machine_identity_closed');
      await stopIdentity(db, row.id, actor, 'stopped_by_operator');
      return 'machine_identity.stopped';
    }, input.reference);
  }

  /** `work` returns the audit action, or false when an exact retry changed nothing. */
  private async change(actor: string, permission: 'review' | 'activate', id: unknown, auth: AuthenticatedSubject | undefined,
    work: (db: PoolClient, row: AdminRow) => Promise<string | false>, reference: string) {
    await this.operators.require(actor, permission);
    if (!validId(id)) return fail(404, 'machine_identity_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const locked = (await db.query<{ owner_organization_id: string | null }>('SELECT owner_organization_id FROM machine_identities WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!locked) return fail(404, 'machine_identity_not_found');
      if (locked.owner_organization_id) await db.query('SELECT 1 FROM organizations WHERE id=$1 FOR SHARE', [locked.owner_organization_id]);
      const row = (await db.query<AdminRow>(`${selection} WHERE m.id=$1`, [id])).rows[0]!;
      const action = await work(db, row);
      await currentOperatorAuthentication(db, actor, auth);
      if (action) await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'machine_identity',$3,$4)`, [actor, action, row.id, reference]);
      const saved = (await db.query<AdminRow>(`${selection} WHERE m.id=$1`, [row.id])).rows[0]!;
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminMachineIdentitiesContract, identity: adminView(saved), changed: action !== false };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
