import type { Pool, PoolClient } from 'pg';
import { currentOperatorRole } from './operator-role-status.js';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, signupRoles, validOperatorReference } from './operators.js';
import { readRegistrationSetting } from './platform-registration.js';
import { requirePrivilegedStepUp } from './platform-roles.js';
import { validId } from './organizations.js';
import { lockApplicationManager } from './application-managers.js';

/** ADR 033: whether new people can join one app. Separate from admission
 * (who may enter) and visibility (who sees it listed). */
export const applicationSignupContract = 'accesslobby.application-signup.v0.1' as const;
/** AccessLobby itself: its sign-up is the platform switch (ADR 031), never a per-app one. */
export const protectedSignupClients: ReadonlySet<string> = new Set(['accesslobby-web', 'accesslobby-api']);
const pageSize = 50;
const cacheMilliseconds = 2_000;
const cacheLimit = 500;

const ownerFail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const operatorFail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;
export const validSignupClientId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value);

interface SignupRow {
  id: string; client_id: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled';
  trust_class: string; admission: 'authenticated_open' | 'grant_required'; owner_person_id: string; owner_organization_id: string | null;
  signup_open: boolean; signup_version: string; signup_changed_at: Date | null; signup_changed_by: string | null;
  signup_changed_as: 'owner' | 'operator' | null; signup_reference: string | null;
}
const columns = `id,client_id,name,status,trust_class,admission,owner_person_id,owner_organization_id,signup_open,signup_version::text AS signup_version,
  signup_changed_at,signup_changed_by,signup_changed_as,signup_reference`;

export function signupView(row: SignupRow) {
  return { id: row.id, clientId: row.client_id, name: row.name, status: row.status, admission: row.admission,
    signup: { open: row.signup_open, version: row.signup_version, changedAt: row.signup_changed_at?.toISOString() ?? null,
      changedBy: row.signup_changed_by, changedAs: row.signup_changed_as, reference: row.signup_reference } };
}

type Change = { open: boolean; expectedVersion: string; reference: string | null };
function parseChange(input: unknown, referenceRequired: boolean, fail: (status: number, code: string) => never): Change {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_signup_change');
  const body = input as Record<string, unknown>;
  const keys = Object.keys(body), allowed = ['open', 'expectedVersion', 'reference'];
  if (keys.some(key => !allowed.includes(key)) || typeof body.open !== 'boolean' || !validVersion(body.expectedVersion) ||
      BigInt(body.expectedVersion) < 1n) return fail(400, 'invalid_signup_change');
  const reference = body.reference === undefined || body.reference === null || body.reference === '' ? null : body.reference;
  if ((reference === null && referenceRequired) || (reference !== null && !validOperatorReference(reference))) {
    return fail(400, 'invalid_signup_change');
  }
  return { open: body.open, expectedVersion: body.expectedVersion, reference: reference as string | null };
}

export class ApplicationSignupStore {
  private cached = new Map<string, { until: number; open: boolean }>();
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  /** The sign-in gateway asks this before any request that creates an account.
   * False when the AccessLobby switch is closed, or when the request names an
   * app whose sign-up is closed. A missing or unknown client leaves the
   * AccessLobby switch to decide. Errors reject and are not cached. */
  async admitsClient(clientId: string): Promise<boolean> {
    const hit = this.cached.get(clientId);
    if (hit && hit.until > Date.now()) return hit.open;
    const result = await this.pool.query<{ signup_open: boolean }>('SELECT signup_open FROM applications WHERE client_id=$1', [clientId]);
    const open = result.rows[0]?.signup_open ?? true;
    if (this.cached.size >= cacheLimit) this.cached.clear();
    this.cached.set(clientId, { until: Date.now() + cacheMilliseconds, open });
    return open;
  }

  private forget(clientId: string) { this.cached.delete(clientId); }

  private async members(db: PoolClient, appId: string) {
    return Number((await db.query<{ count: string }>('SELECT count(*) FROM application_members WHERE application_id=$1', [appId])).rows[0]?.count ?? 0);
  }

  private async platformOpen(db: PoolClient) { return (await readRegistrationSetting(db))?.enabled ?? true; }

  // ---- App owner (/apps/manage) ----

  private async ownerTransaction<T>(actor: string, appId: string, auth: AuthenticatedSubject | undefined, lock: boolean,
    work: (db: PoolClient, row: SignupRow) => Promise<T>): Promise<T> {
    if (!validId(actor) || !validId(appId)) return ownerFail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Calling client, then the application, then the owner: the order other app writers use.
      await lockApplicationOwnerClientAuthentication(db, auth);
      const row = (await db.query<SignupRow>(`SELECT ${columns} FROM applications WHERE id=$1 ${lock ? 'FOR UPDATE' : 'FOR SHARE'}`,
        [appId])).rows[0];
      if (!row || !await lockApplicationManager(db, row, actor)) return ownerFail(404, 'application_not_found');
      const owner = (await db.query<{ status: string; session_not_before: string }>(
        'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      if (!owner) return ownerFail(403, 'application_owner_unavailable');
      await currentGrantOwnerAuthentication(db, actor, owner, auth);
      const result = await work(db, row);
      await currentGrantOwnerAuthentication(db, actor, owner, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async ownerDetail(actor: string, appId: string, auth?: AuthenticatedSubject) {
    return this.ownerTransaction(actor, appId, auth, false, async (db, row) => ({ contract: applicationSignupContract,
      application: signupView(row), members: await this.members(db, row.id), accessLobbySignupOpen: await this.platformOpen(db),
      canChange: !protectedSignupClients.has(row.client_id) && row.status !== 'cancelled' }));
  }

  async ownerChange(actor: string, appId: string, input: unknown, auth?: AuthenticatedSubject) {
    const change = parseChange(input, false, ownerFail);
    return this.afterCommit(await this.ownerTransaction(actor, appId, auth, true, async (db, row) => {
      if (protectedSignupClients.has(row.client_id)) return ownerFail(403, 'protected_application');
      if (row.status === 'cancelled') return ownerFail(409, 'application_signup_unavailable');
      const written = await this.write(db, row, actor, 'owner', change, ownerFail);
      return { contract: applicationSignupContract, application: signupView(written.row), changed: written.changed,
        members: await this.members(db, row.id), accessLobbySignupOpen: await this.platformOpen(db) };
    }));
  }

  /** Also drop the gateway cache after commit, so a read between write and commit cannot keep the old answer. */
  private afterCommit<T extends { application: { clientId: string } }>(result: T): T {
    this.forget(result.application.clientId);
    return result;
  }

  // ---- AccessLobby operators (/admin) ----

  async operatorList(actor: string, after: unknown, auth?: AuthenticatedSubject) {
    if (after !== undefined && after !== '' && !validId(after)) return operatorFail(400, 'invalid_admin_cursor');
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const rows = (await db.query<SignupRow & { members: string }>(`SELECT ${columns},
          (SELECT count(*) FROM application_members m WHERE m.application_id=a.id)::text AS members
        FROM applications a WHERE status IN ('requested','active','suspended') AND client_id <> ALL($1::text[])
          AND ($2::uuid IS NULL OR id>$2::uuid) ORDER BY id LIMIT $3`,
      [[...protectedSignupClients], after ? after : null, pageSize + 1])).rows;
      const page = rows.slice(0, pageSize);
      return { contract: applicationSignupContract, accessLobbySignupOpen: await this.platformOpen(db),
        applications: page.map(row => ({ ...signupView(row), members: Number(row.members) })),
        nextCursor: rows.length > pageSize ? page.at(-1)!.id : null };
    }, auth);
  }

  async operatorDetail(actor: string, appId: string, auth?: AuthenticatedSubject) {
    const roles = await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      if (!validId(appId)) return operatorFail(404, 'application_not_found');
      const row = (await db.query<SignupRow>(`SELECT ${columns} FROM applications WHERE id=$1`, [appId])).rows[0];
      if (!row) return operatorFail(404, 'application_not_found');
      return { contract: applicationSignupContract, application: signupView(row), members: await this.members(db, row.id),
        accessLobbySignupOpen: await this.platformOpen(db),
        canChange: roles.some(role => signupRoles.includes(role)) && !protectedSignupClients.has(row.client_id) && row.status !== 'cancelled' };
    }, auth);
  }

  async operatorChange(actor: string, appId: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor) || !validId(appId)) return operatorFail(404, 'application_not_found');
    const change = parseChange(input, true, operatorFail);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Application, then person, then grants: the order of other operator app writers.
      const row = (await db.query<SignupRow>(`SELECT ${columns} FROM applications WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
      const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
      if (person.rows[0]?.status !== 'active') return operatorFail(403, 'operator_access_denied');
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()}
        AND role=ANY($2::text[]) FOR SHARE`, [actor, signupRoles]);
      if (!grant.rowCount) return operatorFail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      if (!row) return operatorFail(404, 'application_not_found');
      if (protectedSignupClients.has(row.client_id)) return operatorFail(403, 'protected_application');
      if (row.status === 'cancelled') return operatorFail(409, 'application_signup_unavailable');
      const written = await this.write(db, row, actor, 'operator', change, operatorFail);
      if (written.changed) {
        await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
          VALUES($1,$2,'application',$3,$4)`,
        [actor, change.open ? 'application.signup_opened' : 'application.signup_closed', row.id, change.reference]);
      }
      await currentOperatorAuthentication(db, actor, auth);
      const result = { contract: applicationSignupContract, application: signupView(written.row), changed: written.changed,
        members: await this.members(db, row.id), accessLobbySignupOpen: await this.platformOpen(db) };
      await db.query('COMMIT');
      return this.afterCommit(result);
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** The row is locked FOR UPDATE. App entry holds it FOR SHARE, so a close
   * waits for entries in flight and no new member is added after it commits. */
  private async write(db: PoolClient, row: SignupRow, actor: string, as: 'owner' | 'operator', change: Change,
    fail: (status: number, code: string) => never): Promise<{ row: SignupRow; changed: boolean }> {
    // An identical retry of the immediately preceding change is idempotent.
    if (row.signup_open === change.open && row.signup_changed_by === actor.toLowerCase() && row.signup_changed_as === as &&
        row.signup_reference === change.reference && BigInt(row.signup_version) === BigInt(change.expectedVersion) + 1n) {
      return { row, changed: false };
    }
    if (row.signup_version !== change.expectedVersion) return fail(409, 'stale_signup_change');
    if (row.signup_open === change.open) return { row, changed: false };
    const updated = (await db.query<SignupRow>(`UPDATE applications SET signup_open=$2,signup_version=signup_version+1,
        signup_changed_at=clock_timestamp(),signup_changed_by=$3,signup_changed_as=$4,signup_reference=$5
      WHERE id=$1 RETURNING ${columns}`, [row.id, change.open, actor, as, change.reference])).rows[0]!;
    await db.query(`INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)`,
      [row.id, actor, change.open ? 'application.signup_opened' : 'application.signup_closed']);
    this.forget(row.client_id);
    return { row: updated, changed: true };
  }
}
