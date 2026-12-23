import type { Pool, PoolClient } from 'pg';
import { currentOperatorRole } from './operator-role-status.js';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, validOperatorReference } from './operators.js';
import { requirePrivilegedStepUp } from './platform-roles.js';
import { validId } from './organizations.js';

/**
 * ADR 034: the operator's on/off switch for automatic activation, and the
 * private worker's last report. Changing the switch never reaches IAM; the
 * worker reads it before every job.
 */
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^[1-9][0-9]{0,17}$/.test(value);

export const workerStates = ['idle', 'running', 'paused', 'limited', 'not_set_up', 'iam_unavailable'] as const;
export type WorkerState = typeof workerStates[number];
/** The worker reports at least this often; an older report means it is not running. */
export const workerReportSeconds = 15;
export const workerStaleSeconds = 90;

interface AutomationRow {
  enabled: boolean; version: string; reference: string; changed_by: string | null; changed_at: Date;
  worker_seen_at: Date | null; worker_state: WorkerState | null; worker_hourly_limit: number | null; worker_fresh: boolean;
  runs_last_hour: string;
}

const select = `SELECT enabled,version::text AS version,reference,changed_by,changed_at,worker_seen_at,worker_state,
  worker_hourly_limit,(worker_seen_at IS NOT NULL AND worker_seen_at > now() - make_interval(secs => ${workerStaleSeconds})) AS worker_fresh,
  (SELECT count(*) FROM operator_audit_events WHERE action='application.activation_job.automatic_run'
    AND occurred_at > now() - interval '1 hour')::text AS runs_last_hour
  FROM activation_automation_setting WHERE singleton`;

export async function readAutomation(db: Pool | PoolClient, lock = false): Promise<AutomationRow | undefined> {
  if (lock) await db.query('SELECT 1 FROM activation_automation_setting WHERE singleton FOR UPDATE');
  return (await db.query<AutomationRow>(select)).rows[0];
}

/** What the console shows. No credential, host or lease detail leaves the API. */
export function automationView(row: AutomationRow | undefined) {
  if (!row) return { enabled: false, version: '0', reference: null, changedBy: null, changedAt: null,
    worker: { state: 'not_running' as const, seenAt: null, hourlyLimit: null, runsLastHour: 0 } };
  const state = !row.worker_seen_at || !row.worker_fresh ? 'not_running' as const : row.worker_state ?? 'not_running' as const;
  return { enabled: row.enabled, version: row.version, reference: row.reference, changedBy: row.changed_by,
    changedAt: row.changed_at.toISOString(),
    worker: { state, seenAt: row.worker_seen_at?.toISOString() ?? null, hourlyLimit: row.worker_hourly_limit,
      runsLastHour: Number(row.runs_last_hour) } };
}

/**
 * Application operators turn automatic activation on or off. Turning it on
 * needs a fresh second sign-in step, like other governance changes. Turning it
 * off is a safety stop and needs only current operator authority.
 */
export async function changeAutomation(pool: Pool, actor: string, input: unknown, auth?: AuthenticatedSubject) {
  if (!validId(actor)) return fail(403, 'operator_access_denied');
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_automation_change');
  const body = input as Record<string, unknown>;
  if (Object.keys(body).length !== 3 || Object.keys(body).some(key => !['enabled', 'reference', 'expectedVersion'].includes(key)) ||
      typeof body.enabled !== 'boolean' || !validOperatorReference(body.reference) || !validVersion(body.expectedVersion)) {
    return fail(400, 'invalid_automation_change');
  }
  const { enabled, reference, expectedVersion } = body as { enabled: boolean; reference: string; expectedVersion: string };
  if (enabled) requirePrivilegedStepUp(auth);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '5000ms'");
    await lockOperatorClientAuthentication(db, auth);
    const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor]);
    const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='application_operator'
      AND ${currentOperatorRole()} FOR SHARE`, [actor]);
    if (person.rows[0]?.status !== 'active' || !grant.rowCount) return fail(403, 'operator_access_denied');
    await currentOperatorAuthentication(db, actor, auth);
    const row = await readAutomation(db, true);
    if (!row) return fail(409, 'stale_automation_change');
    const unchanged = async () => {
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { automation: automationView(row), changed: false };
    };
    // An identical retry of the immediately preceding change is idempotent.
    if (row.enabled === enabled && row.reference === reference && row.changed_by === actor.toLowerCase() &&
        BigInt(row.version) === BigInt(expectedVersion) + 1n) return await unchanged();
    if (row.version !== expectedVersion) return fail(409, 'stale_automation_change');
    if (row.enabled === enabled) return await unchanged();
    await db.query(`UPDATE activation_automation_setting SET enabled=$1,version=version+1,reference=$2,changed_by=$3,changed_at=now()
      WHERE singleton`, [enabled, reference, actor]);
    await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES($1,$2,'platform_setting','activation_automation',$3)`,
    [actor, enabled ? 'operator.activation_automation.enabled' : 'operator.activation_automation.disabled', reference]);
    const written = await readAutomation(db);
    await currentOperatorAuthentication(db, actor, auth);
    await db.query('COMMIT');
    return { automation: automationView(written), changed: true };
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}
