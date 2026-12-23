import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, operatorContract, signupRoles, validOperatorReference, type OperatorStore } from './operators.js';
import { requirePrivilegedStepUp } from './platform-roles.js';
import { validId } from './organizations.js';

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;

interface SettingRow { open_to_everyone: boolean; version: string; reference: string; changed_by: string; changed_at: Date }
const columns = 'open_to_everyone,version::text AS version,reference,changed_by,changed_at';

async function setting(db: Pool | PoolClient, lock = false) {
  return (await db.query<SettingRow>(`SELECT ${columns} FROM platform_directory_setting WHERE singleton${lock ? ' FOR UPDATE' : ''}`)).rows[0];
}

/** DIR-001: may people read the app directory without signing in? Everyone may until an operator says otherwise. */
export async function directoryOpenToEveryone(db: Pool | PoolClient): Promise<boolean> {
  return (await setting(db))?.open_to_everyone ?? true;
}

const view = (row: SettingRow | undefined) => row
  ? { openToEveryone: row.open_to_everyone, version: row.version, reference: row.reference, changedAt: row.changed_at.toISOString() }
  : { openToEveryone: true, version: '0', reference: null, changedAt: null };

/** The operators' choice of who may read the app directory. The roles are those that open and close sign-up. */
export class PlatformDirectoryStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async detail(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => ({ contract: operatorContract, directory: view(await setting(db)) }), auth);
  }

  async change(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    const invalid = () => fail(400, 'invalid_directory_change');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
    const body = input as Record<string, unknown>, keys = ['openToEveryone', 'reference', 'expectedVersion'];
    if (Object.keys(body).length !== keys.length || Object.keys(body).some(key => !keys.includes(key)) ||
        typeof body.openToEveryone !== 'boolean' || !validOperatorReference(body.reference) || !validVersion(body.expectedVersion)) return invalid();
    const open = body.openToEveryone, reference = body.reference, expected = body.expectedVersion;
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
      const row = await setting(db, true), current = row?.open_to_everyone ?? true;
      const retry = row && current === open && row.reference === reference && row.changed_by === actor.toLowerCase() &&
        BigInt(row.version) === BigInt(expected) + 1n;
      if ((row?.version ?? '0') !== expected && !retry) return fail(409, 'stale_directory_change');
      let saved = row;
      if (current !== open) {
        saved = (await db.query<SettingRow>(row
          ? `UPDATE platform_directory_setting SET open_to_everyone=$1,version=version+1,reference=$2,changed_by=$3,changed_at=now()
              WHERE singleton RETURNING ${columns}`
          : `INSERT INTO platform_directory_setting(open_to_everyone,version,reference,changed_by) VALUES($1,1,$2,$3)
              ON CONFLICT (singleton) DO NOTHING RETURNING ${columns}`, [open, reference, actor])).rows[0];
        if (!saved) return fail(409, 'stale_directory_change');
        await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
          VALUES($1,$2,'platform_setting','app_directory',$3)`,
        [actor, open ? 'operator.directory.opened' : 'operator.directory.closed', reference]);
      }
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: operatorContract, directory: view(saved), changed: current !== open };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
