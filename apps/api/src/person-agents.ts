import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import { agentChangeState, changeUseMinutes, type AgentChangeState } from './agent-changes.js';
import type { AuthenticatedSubject } from './auth.js';
import { machineIdentityState, permittedApplication, usableApplication } from './machine-identities.js';
import { currentPersonPermission } from './machine-sign-in.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

export const personAgentsContract = 'accesslobby.person-agents.v0.1' as const;
export const personAgentMaxDays = 90;
const listLimit = 100;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));

/** `ask`: read, and change only what the person says yes to each time (MID-005). */
export type PersonAgentAccess = 'read' | 'ask' | 'write';
/** SQL: what permission `d` allows, as the person chose it. */
export const personAgentAccess = `CASE WHEN d.asks_before_change THEN 'ask' ELSE d.access END`;

interface PermissionRow { id: string; agent_id: string; agent_name: string; organization_name: string | null; client_id: string; application_name: string;
  access: PersonAgentAccess; allowed_at: Date; expires_at: Date; ended_at: Date | null; end_reason: string | null; working: boolean }
const permissionView = (row: PermissionRow) => ({ id: row.id, agent: { id: row.agent_id, name: row.agent_name, organizationName: row.organization_name },
  application: { clientId: row.client_id, name: row.application_name }, access: row.access, allowedAt: row.allowed_at.toISOString(),
  expiresAt: row.expires_at.toISOString(), endedAt: row.ended_at?.toISOString() ?? null, endReason: row.end_reason,
  // `paused`: allowed, but the agent, the app or the person's own use of the app is not current.
  state: row.ended_at ? 'ended' as const : row.expires_at.getTime() <= Date.now() ? 'expired' as const : row.working ? 'allowed' as const : 'paused' as const });

interface ChangeRow { id: string; agent_id: string; agent_name: string; application_name: string; summary: string; requested_at: Date; answer_by: Date; use_by: Date | null; state: AgentChangeState }
const changeView = (row: ChangeRow) => ({ id: row.id, agent: { id: row.agent_id, name: row.agent_name }, application: { name: row.application_name }, summary: row.summary,
  requestedAt: row.requested_at.toISOString(), answerBy: row.answer_by.toISOString(), useBy: row.use_by?.toISOString() ?? null, state: row.state });

/** The app is one agent `m` may use now, through its own owner or the app's. */
const agentMayUse = `(EXISTS(SELECT 1 FROM machine_identity_applications x WHERE x.machine_identity_id=m.id AND x.application_id=a.id AND ${usableApplication})
  OR EXISTS(SELECT 1 FROM machine_app_permissions g WHERE g.machine_identity_id=m.id AND g.application_id=a.id AND ${permittedApplication}))`;

/** Disconnecting an app ends what agents may do for the person there. Signing in again later does not bring it back. */
export const endAgentPermissionsForApp = (db: PoolClient, personId: string, clientId: string) => db.query(`UPDATE person_agent_permissions
  SET ended_at=clock_timestamp(),end_reason='disconnected' WHERE person_id=$1 AND ended_at IS NULL AND application_id=(SELECT id FROM applications WHERE client_id=$2)`, [personId, clientId]);

/**
 * MID-004. What a person lets an AI agent do for them: one agent, one app they
 * use, read only or also change, until an end date of at most 90 days. It never
 * gives the agent more than it may already do in that app, or more than the
 * person may do there.
 */
export class PersonAgentStore extends AccountSessionsStore {
  constructor(private readonly agentPool: Pool) { super(agentPool); }

  async overview(personId: string, actor: AuthenticatedSubject) {
    return this.transaction(personId, actor, async db => {
      const rows = await this.permissions(db, personId, null);
      return { contract: personAgentsContract, truncated: rows.length > listLimit, permissions: rows.slice(0, listLimit).map(permissionView),
        changes: await this.changes(db, personId, null) };
    });
  }

  async agent(personId: string, actor: AuthenticatedSubject, agentId: unknown) {
    return this.transaction(personId, actor, db => this.agentView(db, personId, agentId));
  }

  /** Body `{ "clientId", "access": "read" | "ask" | "write", "days" }`. A new answer for the same app replaces the earlier one. */
  async allow(personId: string, actor: AuthenticatedSubject, agentId: unknown, input: unknown) {
    if (!exactly(input, ['clientId', 'access', 'days']) || typeof input.clientId !== 'string' || !['read', 'ask', 'write'].includes(input.access as string) ||
        !Number.isSafeInteger(input.days) || (input.days as number) < 1 || (input.days as number) > personAgentMaxDays) return fail(400, 'invalid_agent_permission');
    return this.transaction(personId, actor, async db => {
      const { agent, applications } = await this.agentView(db, personId, agentId);
      const app = applications.find(item => item.clientId === input.clientId);
      if (!app) return fail(409, 'agent_app_unavailable');
      if (input.access !== 'read' && app.access === 'read') return fail(409, 'agent_access_too_high');
      // Two answers for the same agent at once: the second waits for the first.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['person-agent', personId.toLowerCase(), agent.id])]);
      await db.query(`UPDATE person_agent_permissions SET ended_at=clock_timestamp(),end_reason=CASE WHEN expires_at<=clock_timestamp() THEN 'lapsed' ELSE 'replaced' END
        WHERE person_id=$1 AND machine_identity_id=$2 AND application_id=$3 AND ended_at IS NULL`, [personId, agent.id, app.id]);
      const id = randomUUID();
      await db.query(`INSERT INTO person_agent_permissions(id,person_id,machine_identity_id,application_id,access,allowed_at,expires_at,asks_before_change)
        VALUES($1,$2,$3,$4,$5,now(),now()+make_interval(days => $6),$7)`, [id, personId, agent.id, app.id, input.access === 'write' ? 'write' : 'read', input.days, input.access === 'ask']);
      return { ...await this.agentView(db, personId, agentId), permissionId: id };
    });
  }

  /** Body `{ "confirm": true }`. Never refused as out of date: this is the stop switch. */
  async stop(personId: string, actor: AuthenticatedSubject, permissionId: unknown, input: unknown) {
    if (!exactly(input, ['confirm']) || input.confirm !== true) return fail(400, 'invalid_agent_permission_stop');
    if (!validId(permissionId)) return fail(404, 'agent_permission_not_found');
    return this.transaction(personId, actor, async db => {
      const row = (await db.query<{ ended_at: Date | null }>('SELECT ended_at FROM person_agent_permissions WHERE id=$1 AND person_id=$2 FOR UPDATE', [permissionId, personId])).rows[0];
      if (!row) return fail(404, 'agent_permission_not_found');
      if (!row.ended_at) await db.query("UPDATE person_agent_permissions SET ended_at=clock_timestamp(),end_reason='stopped' WHERE id=$1", [permissionId]);
      return { contract: personAgentsContract, permissionId: permissionId.toLowerCase(), stopped: true as const, changed: !row.ended_at };
    });
  }

  /** MID-005. Body `{ "answer": "allowed" | "refused" }`. A yes needs a permission that counts now; a no is always taken. */
  async answerChange(personId: string, actor: AuthenticatedSubject, changeId: unknown, input: unknown) {
    if (!exactly(input, ['answer']) || (input.answer !== 'allowed' && input.answer !== 'refused')) return fail(400, 'invalid_agent_change_answer');
    const { answer } = input;
    if (!validId(changeId)) return fail(404, 'agent_change_not_found');
    return this.transaction(personId, actor, async db => {
      const row = (await db.query<{ answer: string | null; state: AgentChangeState; working: boolean }>(`SELECT h.answer,${agentChangeState} AS state,
          (${machineIdentityState}='approved' AND a.status='active' AND ${currentPersonPermission} AND ${agentMayUse}) AS working
        FROM agent_change_requests h JOIN person_agent_permissions d ON d.id=h.permission_id JOIN machine_identities m ON m.id=d.machine_identity_id JOIN applications a ON a.id=d.application_id
        WHERE h.id=$1 AND d.person_id=$2 FOR UPDATE OF h`, [changeId, personId])).rows[0];
      if (!row) return fail(404, 'agent_change_not_found');
      const changed = row.answer === null;
      if (!changed && row.answer !== answer) return fail(409, 'agent_change_answered');
      if (changed && row.state !== 'waiting') return fail(409, 'agent_change_expired');
      if (changed && answer === 'allowed' && !row.working) return fail(409, 'agent_change_unavailable');
      if (changed) await db.query(`UPDATE agent_change_requests SET answer=$2,answered_at=t.now,use_by=CASE WHEN $2='allowed' THEN t.now+make_interval(mins => $3) END
        FROM (SELECT clock_timestamp() AS now) t WHERE id=$1`, [changeId, answer, changeUseMinutes]);
      return { contract: personAgentsContract, changeId: changeId.toLowerCase(), answer, changed };
    });
  }

  /** Questions that wait for the person, soonest to close first; for one agent also the newest answers. */
  private async changes(db: PoolClient, personId: string, agentId: string | null) {
    return (await db.query<ChangeRow>(`SELECT h.id,m.id AS agent_id,m.name AS agent_name,a.name AS application_name,h.summary,h.requested_at,h.answer_by,h.use_by,${agentChangeState} AS state
      FROM agent_change_requests h JOIN person_agent_permissions d ON d.id=h.permission_id JOIN machine_identities m ON m.id=d.machine_identity_id JOIN applications a ON a.id=d.application_id
      WHERE d.person_id=$1 AND (($2::uuid IS NULL AND h.answer IS NULL AND h.answer_by>clock_timestamp() AND d.ended_at IS NULL AND d.expires_at>clock_timestamp()) OR m.id=$2)
      ORDER BY (h.answer IS NULL AND h.answer_by>clock_timestamp()) DESC,CASE WHEN h.answer IS NULL AND h.answer_by>clock_timestamp() THEN h.answer_by END,h.requested_at DESC,h.id LIMIT 50`,
    [personId, agentId])).rows.map(changeView);
  }

  /** An agent opens only while it works, or while the person still has an open permission to stop. */
  private async agentView(db: PoolClient, personId: string, agentId: unknown) {
    const agent = validId(agentId) ? (await db.query<{ id: string; name: string; purpose: string; organization_name: string | null; mine: boolean; expires_at: Date; working: boolean }>(
      `SELECT m.id,m.name,m.purpose,(SELECT name FROM organizations o WHERE o.id=m.owner_organization_id) AS organization_name,coalesce(m.owner_person_id=$2,false) AS mine,
        m.expires_at,${machineIdentityState}='approved' AS working FROM machine_identities m WHERE m.id=$1 AND m.kind='ai_agent'
        AND (${machineIdentityState}='approved' OR EXISTS(SELECT 1 FROM person_agent_permissions d WHERE d.machine_identity_id=m.id AND d.person_id=$2 AND d.ended_at IS NULL))`,
      [agentId, personId])).rows[0] : undefined;
    if (!agent) return fail(404, 'agent_not_found');
    const applications = agent.working ? (await db.query<{ id: string; client_id: string; name: string; access: 'read' | 'write' }>(
      `SELECT a.id,a.client_id,a.name,coalesce((SELECT x.access FROM machine_identity_applications x WHERE x.machine_identity_id=m.id AND x.application_id=a.id AND ${usableApplication}),
          (SELECT g.access FROM machine_app_permissions g WHERE g.machine_identity_id=m.id AND g.application_id=a.id AND ${permittedApplication})) AS access
        FROM machine_identities m JOIN applications a ON a.trust_class='first_party' AND a.status='active' AND ${agentMayUse}
          JOIN person_application_connections c ON c.client_id=a.client_id AND c.person_id=$2 AND c.disconnected_at IS NULL
        WHERE m.id=$1 ORDER BY a.name,a.id LIMIT $3`, [agent.id, personId, listLimit])).rows : [];
    const rows = await this.permissions(db, personId, agent.id);
    return { contract: personAgentsContract, agent: { id: agent.id, name: agent.name, purpose: agent.purpose, organizationName: agent.organization_name, mine: agent.mine,
      expiresAt: agent.expires_at.toISOString(), working: agent.working },
    applications: applications.map(row => ({ id: row.id, clientId: row.client_id, name: row.name, access: row.access })),
    permissions: rows.slice(0, listLimit).map(permissionView), changes: await this.changes(db, personId, agent.id) };
  }

  private async permissions(db: PoolClient, personId: string, agentId: string | null) {
    return (await db.query<PermissionRow>(`SELECT d.id,m.id AS agent_id,m.name AS agent_name,(SELECT name FROM organizations o WHERE o.id=m.owner_organization_id) AS organization_name,
        a.client_id,a.name AS application_name,${personAgentAccess} AS access,d.allowed_at,d.expires_at,d.ended_at,d.end_reason,
        (${machineIdentityState}='approved' AND a.status='active' AND ${currentPersonPermission} AND ${agentMayUse}) AS working
      FROM person_agent_permissions d JOIN machine_identities m ON m.id=d.machine_identity_id JOIN applications a ON a.id=d.application_id
      WHERE d.person_id=$1 AND ($2::uuid IS NULL OR m.id=$2) ORDER BY (d.ended_at IS NULL) DESC,d.allowed_at DESC,d.id LIMIT $3`, [personId, agentId, listLimit + 1])).rows;
  }

  private async transaction<T>(personId: string, actor: AuthenticatedSubject, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.agentPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await this.person(db, personId, actor, 'share');
      const result = await work(db);
      await this.person(db, personId, actor, 'share');
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
