import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { currentMachineAccess, validClientId, type VerifiedMachine } from './machine-sign-in.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

/**
 * MID-005. A person may let an AI agent read, and have it ask before each
 * change. The agent describes one change; the person says yes or no; a yes
 * gives one pass for that one change. The app is told the words the person saw.
 */
export const agentChangeContract = 'accesslobby.agent-change.v0.1' as const;
/** How long a question stays open, and how long a yes can be used. */
export const changeAnswerHours = 24, changeUseMinutes = 60;
/** For one permission: an agent cannot bury the person in questions. */
export const openChangeLimit = 5, dailyChangeLimit = 50;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

export type AgentChangeState = 'waiting' | 'allowed' | 'refused' | 'used' | 'expired';
export interface AgentChangeRow { id: string; summary: string; requested_at: Date; answer_by: Date; answer: 'allowed' | 'refused' | null; answered_at: Date | null; use_by: Date | null; used_at: Date | null; state: AgentChangeState }
/** SQL: where change request `h` stands now. */
export const agentChangeState = `CASE WHEN h.used_at IS NOT NULL THEN 'used' WHEN h.answer='refused' THEN 'refused'
  WHEN h.answer='allowed' THEN CASE WHEN h.use_by>clock_timestamp() THEN 'allowed' ELSE 'expired' END
  WHEN h.answer_by>clock_timestamp() THEN 'waiting' ELSE 'expired' END`;
const columns = `h.id,h.summary,h.requested_at,h.answer_by,h.answer,h.answered_at,h.use_by,h.used_at,${agentChangeState} AS state`;
const view = (row: AgentChangeRow) => ({ contract: agentChangeContract, change: { id: row.id, summary: row.summary, state: row.state, requestedAt: row.requested_at.toISOString(),
  answerBy: row.answer_by.toISOString(), useBy: row.use_by?.toISOString() ?? null } });

/** One line of plain words. Hidden and direction-changing characters could make the person read something else. */
export function parseChangeSummary(value: unknown): string {
  const summary = typeof value === 'string' ? value.trim() : '';
  return summary.length < 10 || summary.length > 300 || /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2028\u2029]/u.test(summary) ? fail(400, 'invalid_agent_change') : summary;
}

/** The agent asks. Body `{ "clientId", "permissionId", "summary" }`. The same question while one is open is the same request. */
export async function requestAgentChange(pool: Pool, machine: VerifiedMachine, input: unknown) {
  const body = input as { clientId?: unknown; permissionId?: unknown; summary?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'clientId,permissionId,summary' ||
      !validClientId(body.clientId) || !validId(body.permissionId)) return fail(400, 'invalid_agent_change');
  const clientId = body.clientId, permissionId = body.permissionId.toLowerCase(), summary = parseChangeSummary(body.summary);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout='5000ms'");
    // Questions of one permission wait for each other, so the limits hold.
    await db.query('SELECT 1 FROM person_agent_permissions WHERE id=$1 FOR UPDATE', [permissionId]);
    const access = await currentMachineAccess(db, machine, clientId, permissionId);
    if (!access) return fail(403, 'machine_access_denied');
    if (!access.asksBeforeChange) return fail(409, 'agent_change_not_needed');
    const found = (await db.query<AgentChangeRow>(`SELECT ${columns} FROM agent_change_requests h WHERE h.permission_id=$1 AND h.summary=$2 AND h.answer IS NULL
      AND h.answer_by>clock_timestamp() LIMIT 1`, [permissionId, summary])).rows[0];
    if (!found) {
      const counts = (await db.query<{ open: number; day: number }>(`SELECT (count(*) FILTER (WHERE answer IS NULL AND answer_by>clock_timestamp()))::int AS open,count(*)::int AS day
        FROM agent_change_requests WHERE permission_id=$1 AND requested_at>clock_timestamp()-interval '1 day'`, [permissionId])).rows[0]!;
      if (counts.open >= openChangeLimit || counts.day >= dailyChangeLimit) return fail(429, 'agent_change_limit');
    }
    const row = found ?? (await db.query<AgentChangeRow>(`INSERT INTO agent_change_requests AS h(id,permission_id,summary,requested_at,answer_by)
      VALUES($1,$2,$3,now(),now()+make_interval(hours => $4)) RETURNING ${columns}`, [randomUUID(), permissionId, summary, changeAnswerHours])).rows[0]!;
    await db.query('COMMIT');
    return view(row);
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}

/** The agent looks whether the person answered. Only the agent that asked, and only while its permission stands. */
export async function readAgentChange(pool: Pool, machine: VerifiedMachine, id: unknown) {
  const found = validId(id) ? (await pool.query<AgentChangeRow & { client_id: string; permission_id: string }>(`SELECT ${columns},h.permission_id,a.client_id FROM agent_change_requests h
    JOIN person_agent_permissions d ON d.id=h.permission_id JOIN applications a ON a.id=d.application_id WHERE h.id=$1 AND d.machine_identity_id=$2`, [id, machine.identityId])).rows[0] : undefined;
  if (!found || !await currentMachineAccess(pool, machine, found.client_id, found.permission_id)) return fail(403, 'machine_access_denied');
  return view(found);
}

/** Uses the yes, once. The caller makes the pass in the same transaction. */
export async function useAgentChange(db: PoolClient, id: string, permissionId: string): Promise<{ id: string; summary: string }> {
  return (await db.query<{ id: string; summary: string }>(`UPDATE agent_change_requests SET used_at=clock_timestamp() WHERE id=$1 AND permission_id=$2
    AND answer='allowed' AND use_by>clock_timestamp() AND used_at IS NULL RETURNING id,summary`, [id, permissionId])).rows[0] ?? fail(403, 'machine_access_denied');
}
