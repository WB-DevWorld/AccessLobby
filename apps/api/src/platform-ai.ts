import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { aiSetting, monthlyCeilingUsd, reserveMicros, spentThisMonth, writerStaleSeconds } from './ai-spending.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, operatorContract, signupRoles, validOperatorReference, type OperatorStore } from './operators.js';
import { requirePrivilegedStepUp } from './platform-roles.js';
import { validId } from './organizations.js';

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;
const exact = (input: unknown, keys: string[]): input is Record<string, unknown> => !!input && typeof input === 'object' && !Array.isArray(input) &&
  Object.keys(input).length === keys.length && Object.keys(input).every(key => keys.includes(key));

interface SettingRow { enabled: boolean; monthly_limit_usd: number; version: string; reference: string; changed_by: string; changed_at: Date }
const columns = 'enabled,monthly_limit_usd,version::text AS version,reference,changed_by,changed_at';
const setting = async (db: PoolClient, lock = false) =>
  (await db.query<SettingRow>(`SELECT ${columns} FROM platform_ai_setting WHERE singleton${lock ? ' FOR UPDATE' : ''}`)).rows[0];
const view = (row: SettingRow | undefined) => ({ enabled: row?.enabled ?? true, monthlyLimitUsd: Math.min(row?.monthly_limit_usd ?? monthlyCeilingUsd, monthlyCeilingUsd),
  ceilingUsd: monthlyCeilingUsd, version: row?.version ?? '0', reference: row?.reference ?? null, changedAt: row?.changed_at.toISOString() ?? null });

export const aiDescriptionStates = ['waiting', 'writing', 'written', 'failed'] as const;
export type AiDescriptionState = typeof aiDescriptionStates[number];
const jobStates: Record<AiDescriptionState, string> = { waiting: 'queued', writing: 'running', written: 'done', failed: 'failed' };
const stateOf = (status: string) => aiDescriptionStates.find(state => jobStates[state] === status)!;
const pageSize = 25;

export function parseAiQuery(query: unknown): { state: AiDescriptionState | null; after: string | null } {
  const source = (query ?? {}) as Record<string, unknown>;
  if (typeof source !== 'object' || Array.isArray(source) || Object.keys(source).some(key => !['state', 'after'].includes(key)) ||
      !(source.state === undefined || aiDescriptionStates.includes(source.state as AiDescriptionState)) ||
      !(source.after === undefined || validId(source.after))) return fail(400, 'invalid_admin_query');
  return { state: source.state as AiDescriptionState | undefined ?? null, after: source.after as string | undefined ?? null };
}

/** AIC-001: the operators' view of AI, its switch and limit, and another try for a text that failed. */
export class PlatformAiStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  /** Everything the page needs in one answer. */
  async detail(actor: string, query: unknown, auth?: AuthenticatedSubject) {
    const { state, after } = parseAiQuery(query);
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const writer = (await db.query<{ state: string; daily_limit: number; seen_at: Date; fresh: boolean }>(`SELECT state,daily_limit,seen_at,
        seen_at > now() - make_interval(secs => ${writerStaleSeconds}) AS fresh FROM ai_writer_report WHERE singleton`)).rows[0];
      const facts = (await db.query<{ started: string; problem: string | null; problem_at: Date | null; waiting: string; writing: string; written: string; failed: string }>(`SELECT
        (SELECT count(*) FROM application_description_history WHERE action='started' AND occurred_at > now() - interval '1 day') AS started,
        l.detail AS problem,l.occurred_at AS problem_at,
        count(*) FILTER (WHERE j.status='queued') AS waiting,count(*) FILTER (WHERE j.status='running') AS writing,
        count(*) FILTER (WHERE j.status='done') AS written,count(*) FILTER (WHERE j.status='failed') AS failed
        FROM (SELECT 1) one LEFT JOIN (SELECT action,detail,occurred_at FROM application_description_history
            WHERE action IN ('failed','written_by_ai') ORDER BY occurred_at DESC LIMIT 1) l ON l.action='failed' AND l.detail LIKE 'provider\\_%'
          LEFT JOIN application_description_jobs j ON true
        GROUP BY l.detail,l.occurred_at`)).rows[0]!;
      const rows = (await db.query<{ id: string; name: string; client_id: string; status: string; attempts: number; not_before: Date; listed: boolean;
        origin: string | null; detail: string | null; cost: string }>(`SELECT a.id,a.name,a.client_id,j.status,j.attempts,j.not_before,COALESCE(e.listed,false) AS listed,d.origin,
          (SELECT CASE WHEN h.action='failed' THEN h.detail END FROM application_description_history h
            WHERE h.application_id=a.id AND h.action<>'started' ORDER BY h.occurred_at DESC LIMIT 1) AS detail,
          (SELECT COALESCE(sum(r.cost_micros),0)::text FROM ai_requests r WHERE r.application_id=a.id) AS cost
        FROM application_description_jobs j JOIN applications a ON a.id=j.application_id
          LEFT JOIN application_directory_entries e ON e.application_id=a.id
          LEFT JOIN application_long_descriptions d ON d.application_id=a.id
        WHERE ($1::text IS NULL OR j.status=$1) AND ($2::uuid IS NULL OR a.id>$2::uuid) ORDER BY a.id LIMIT $3`,
      [state && jobStates[state], after, pageSize + 1])).rows;
      const page = rows.slice(0, pageSize);
      return { contract: operatorContract, setting: view(await setting(db)),
        spending: { monthMicros: await spentThisMonth(db), reserveMicros },
        writer: { state: writer?.fresh ? writer.state : 'not_running', seenAt: writer?.seen_at.toISOString() ?? null,
          dailyLimit: writer?.daily_limit ?? null, startedToday: Number(facts.started), problem: facts.problem, problemAt: facts.problem_at?.toISOString() ?? null },
        counts: { waiting: Number(facts.waiting), writing: Number(facts.writing), written: Number(facts.written), failed: Number(facts.failed) },
        descriptions: page.map(row => ({ applicationId: row.id, name: row.name, clientId: row.client_id, state: stateOf(row.status), listed: row.listed,
          origin: row.origin, attempts: row.attempts, reason: row.detail, nextTryAt: row.status === 'queued' ? row.not_before.toISOString() : null, costMicros: Number(row.cost) })),
        nextCursor: rows.length > pageSize ? page.at(-1)!.id : null };
    }, auth);
  }

  /** Same locks and checks as the other operator settings. */
  private async change<T>(actor: string, auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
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
      const result = await work(db);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async changeSetting(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    if (!exact(input, ['enabled', 'monthlyLimitUsd', 'reference', 'expectedVersion']) || typeof input.enabled !== 'boolean' ||
        !Number.isInteger(input.monthlyLimitUsd) || !validOperatorReference(input.reference) || !validVersion(input.expectedVersion)) return fail(400, 'invalid_ai_change');
    const { enabled, reference, expectedVersion: expected } = input, limit = input.monthlyLimitUsd as number;
    if (limit < 1 || limit > monthlyCeilingUsd) return fail(400, 'ai_limit_out_of_range');
    return this.change(actor, auth, async db => {
      const row = await setting(db, true), current = await aiSetting(db);
      const same = current.enabled === enabled && current.monthlyLimitUsd === limit;
      const retry = row && same && row.reference === reference && row.changed_by === actor.toLowerCase() && BigInt(row.version) === BigInt(expected) + 1n;
      if ((row?.version ?? '0') !== expected && !retry) return fail(409, 'stale_ai_change');
      if (same) return { contract: operatorContract, setting: view(row), changed: false };
      const saved = (await db.query<SettingRow>(row
        ? `UPDATE platform_ai_setting SET enabled=$1,monthly_limit_usd=$2,version=version+1,reference=$3,changed_by=$4,changed_at=now() WHERE singleton RETURNING ${columns}`
        : `INSERT INTO platform_ai_setting(enabled,monthly_limit_usd,version,reference,changed_by) VALUES($1,$2,1,$3,$4)
            ON CONFLICT (singleton) DO NOTHING RETURNING ${columns}`, [enabled, limit, reference, actor])).rows[0];
      if (!saved) return fail(409, 'stale_ai_change');
      const actions = [...current.enabled === enabled ? [] : [enabled ? 'operator.ai.enabled' : 'operator.ai.disabled'],
        ...current.monthlyLimitUsd === limit ? [] : ['operator.ai.limit_changed']];
      for (const action of actions) await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'platform_setting','ai',$3)`, [actor, action, reference]);
      return { contract: operatorContract, setting: view(saved), changed: true };
    });
  }

  /** Three fresh attempts for a text that failed. The switch and both limits still apply. */
  async retry(actor: string, appId: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    if (!validId(appId)) return fail(404, 'description_not_found');
    if (!exact(input, ['reference']) || !validOperatorReference(input.reference)) return fail(400, 'invalid_description_retry');
    const reference = input.reference;
    return this.change(actor, auth, async db => {
      // The writer and the owner take the application before the job.
      await db.query('SELECT 1 FROM applications WHERE id=$1 FOR SHARE', [appId]);
      const job = (await db.query<{ status: string; attempts: number }>('SELECT status,attempts FROM application_description_jobs WHERE application_id=$1 FOR UPDATE', [appId])).rows[0];
      if (!job) return fail(404, 'description_not_found');
      const done = { contract: operatorContract, applicationId: appId.toLowerCase(), changed: false };
      // The same request sent twice is confirmed, not repeated.
      if (job.status === 'queued' && job.attempts === 0) return done;
      if (job.status !== 'failed') return fail(409, 'description_not_failed');
      await db.query("UPDATE application_description_jobs SET status='queued',attempts=0,not_before=clock_timestamp() WHERE application_id=$1", [appId]);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,'application.description_retried','application',$2,$3)`, [actor, appId.toLowerCase(), reference]);
      return { ...done, changed: true };
    });
  }
}
