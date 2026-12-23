import type { Pool, PoolClient } from 'pg';
import { currentOperatorRole } from './operator-role-status.js';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { signupRoles, OperatorError, OperatorStore, operatorContract, validOperatorReference } from './operators.js';
import { requirePrivilegedStepUp } from './platform-roles.js';
import { validId } from './organizations.js';

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;

interface SettingRow {
  enabled: boolean; version: string; reference: string; changed_by: string | null; changed_at: Date;
  applied_version: string | null; applied_enabled: boolean | null; applied_at: Date | null;
}

export function registrationView(row: SettingRow | undefined) {
  if (!row) return { recorded: false as const, version: '0', enabled: null, reference: null, changedBy: null, changedAt: null,
    applied: null };
  return { recorded: true as const, version: row.version, enabled: row.enabled, reference: row.reference,
    changedBy: row.changed_by, changedAt: row.changed_at.toISOString(),
    applied: row.applied_version === null ? null : { version: row.applied_version, enabled: row.applied_enabled!,
      appliedAt: row.applied_at!.toISOString(), current: row.applied_version === row.version } };
}

const select = `SELECT enabled,version::text AS version,reference,changed_by,changed_at,applied_version::text AS applied_version,
  applied_enabled,applied_at FROM platform_registration_setting WHERE singleton`;

export async function readRegistrationSetting(db: Pool | PoolClient, lock = false) {
  return (await db.query<SettingRow>(`${select}${lock ? ' FOR UPDATE' : ''}`)).rows[0];
}

const cacheMilliseconds = 2_000;

/** The single answer behind GET /v1/public/registration (ADR 031, ADR 033):
 * the deployment's limit, then the AccessLobby switch, then the starting app's
 * own switch. A closed deployment answers without touching the database. */
export async function registrationOpen(deploymentOpen: boolean, platform: { admits(): Promise<boolean> },
  app?: () => Promise<boolean>): Promise<boolean> {
  if (!deploymentOpen) return false;
  if (!await platform.admits()) return false;
  return app ? app() : true;
}

/** The operator's recorded sign-up choice (ADR 031). Recording never touches
 * the IAM realm. The sign-in gateway asks admits() before any request that
 * creates an account, so a saved choice takes effect within seconds. */
export class PlatformRegistrationStore {
  private cached?: { until: number; open: boolean };
  private pending?: Promise<boolean>;
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  /** False only when an operator has closed sign-up. With no saved choice the
   * realm's own deployment setting decides. Failures reject and are not cached,
   * so the gateway refuses rather than guesses. */
  async admits(): Promise<boolean> {
    if (this.cached && this.cached.until > Date.now()) return this.cached.open;
    this.pending ??= readRegistrationSetting(this.pool).then(row => {
      const open = row?.enabled ?? true;
      this.cached = { until: Date.now() + cacheMilliseconds, open };
      return open;
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  async detail(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => ({ contract: operatorContract,
      registration: registrationView(await readRegistrationSetting(db)) }), auth);
  }

  async change(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_registration_change');
    const body = input as Record<string, unknown>;
    if (Object.keys(body).length !== 3 || Object.keys(body).some(key => !['enabled', 'reference', 'expectedVersion'].includes(key)) ||
        typeof body.enabled !== 'boolean' || !validOperatorReference(body.reference) || !validVersion(body.expectedVersion)) {
      return fail(400, 'invalid_registration_change');
    }
    const enabled = body.enabled, reference = body.reference, expected = body.expectedVersion;
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
      if (person.rows[0]?.status !== 'active') return fail(403, 'operator_access_denied');
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()}
        AND role=ANY($2::text[]) FOR SHARE`, [actor, signupRoles]);
      if (!grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const row = await readRegistrationSetting(db, true);
      const unchanged = async () => {
        await currentOperatorAuthentication(db, actor, auth);
        await db.query('COMMIT');
        return { contract: operatorContract, registration: registrationView(row), changed: false };
      };
      // An identical retry of the immediately preceding change is idempotent.
      if (row && row.enabled === enabled && row.reference === reference && row.changed_by === actor.toLowerCase() &&
          BigInt(row.version) === BigInt(expected) + 1n) return await unchanged();
      if ((row?.version ?? '0') !== expected) return fail(409, 'stale_registration_change');
      if (row && row.enabled === enabled) return await unchanged();
      const written = row
        ? await db.query<SettingRow>(`UPDATE platform_registration_setting SET enabled=$1,version=version+1,reference=$2,
            changed_by=$3,changed_at=now() WHERE singleton RETURNING enabled,version::text AS version,reference,changed_by,changed_at,
            applied_version::text AS applied_version,applied_enabled,applied_at`, [enabled, reference, actor])
        : await db.query<SettingRow>(`INSERT INTO platform_registration_setting(enabled,version,reference,changed_by)
            VALUES($1,1,$2,$3) ON CONFLICT (singleton) DO NOTHING RETURNING enabled,version::text AS version,reference,changed_by,
            changed_at,applied_version::text AS applied_version,applied_enabled,applied_at`, [enabled, reference, actor]);
      if (!written.rowCount) return fail(409, 'stale_registration_change');
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'platform_setting','registration',$3)`,
      [actor, enabled ? 'operator.registration.opened' : 'operator.registration.closed', reference]);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      this.cached = undefined;
      return { contract: operatorContract, registration: registrationView(written.rows[0]), changed: true };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
