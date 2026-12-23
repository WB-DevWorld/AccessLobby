import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { validId } from './organizations.js';

export const adminInvitationReportsContract = 'accesslobby.admin-invitation-reports.v0.1' as const;
const pageSize = 25;
/** How far back earlier reports about the same inviter or organization are counted. */
const historyDays = 90;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

interface ReportRow {
  id: string; invitation_id: string; organization_id: string; inviter_person_id: string; reporter_person_id: string; reason: string;
  status: 'open' | 'no_action' | 'action_taken'; created_at: Date; closed_at: Date | null; closed_by: string | null; reference: string | null;
}
const view = (row: ReportRow) => ({ id: row.id, status: row.status, reason: row.reason, createdAt: row.created_at.toISOString(),
  closedAt: row.closed_at?.toISOString() ?? null });

/**
 * INV-002. Reports of organization invitations, for AccessLobby's operators.
 * Every operator may read the queue; an identity operator closes a report.
 * Closing records an outcome and changes nothing else: suspending the inviter
 * is its own action on the person's page. The organization is never told.
 */
export class InvitationReportsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actor: string, query: unknown, auth?: AuthenticatedSubject) {
    const q = record(query) ? query : {};
    if (Object.keys(q).some(key => key !== 'status' && key !== 'after')) return fail(400, 'invalid_report_query');
    const status = q.status === undefined ? 'open' : q.status;
    if (status !== 'open' && status !== 'closed') return fail(400, 'invalid_report_query');
    if (q.after !== undefined && !validId(q.after)) return fail(400, 'invalid_report_query');
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const canManage = (await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()}`, [actor])).rowCount === 1;
      // Open reports oldest first (the queue); closed ones newest first (history).
      const open = status === 'open', step = open ? 'ASC' : 'DESC';
      const rows = (await db.query<ReportRow & { organization_name: string; organization_status: string; organization_created_at: Date;
        inviter_name: string | null; inviter_status: string; inviter_reports: number; organization_reports: number }>(`SELECT r.*,
          o.name AS organization_name,o.status AS organization_status,o.created_at AS organization_created_at,p.status AS inviter_status,
          COALESCE(i.inviter_name,e.inviter_name) AS inviter_name,
          (SELECT count(*)::int FROM organization_invitation_reports n WHERE n.inviter_person_id=r.inviter_person_id
            AND n.created_at>statement_timestamp()-make_interval(days=>$3)) AS inviter_reports,
          (SELECT count(*)::int FROM organization_invitation_reports n WHERE n.organization_id=r.organization_id
            AND n.created_at>statement_timestamp()-make_interval(days=>$3)) AS organization_reports
        FROM organization_invitation_reports r JOIN organizations o ON o.id=r.organization_id JOIN persons p ON p.id=r.inviter_person_id
          LEFT JOIN organization_invitations i ON i.id=r.invitation_id LEFT JOIN organization_email_invitations e ON e.id=r.invitation_id
        WHERE ${open ? "r.status='open'" : "r.status<>'open'"} AND ($1::uuid IS NULL OR (r.created_at,r.id) ${open ? '>' : '<'}
          (SELECT c.created_at,c.id FROM organization_invitation_reports c WHERE c.id=$1::uuid))
        ORDER BY r.created_at ${step},r.id ${step} LIMIT $2`, [q.after ?? null, pageSize + 1, historyDays])).rows;
      const page = rows.slice(0, pageSize);
      return { contract: adminInvitationReportsContract, status, canManage, historyDays,
        reports: page.map(row => ({ ...view(row), invitationId: row.invitation_id,
          organization: { id: row.organization_id, name: row.organization_name, status: row.organization_status,
            createdAt: row.organization_created_at.toISOString(), reports: row.organization_reports },
          inviter: { personId: row.inviter_person_id, name: row.inviter_name, status: row.inviter_status, reports: row.inviter_reports },
          reporterPersonId: row.reporter_person_id, closedBy: row.closed_by, reference: row.reference })),
        nextCursor: rows.length > pageSize ? page.at(-1)!.id : null };
    }, auth);
  }

  /** Body `{ "outcome": "no_action" | "action_taken", "reference": "<ticket>" }`. */
  async close(actor: string, reportId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'people');
    if (!validId(reportId)) return fail(404, 'invitation_report_not_found');
    if (!record(input) || Object.keys(input).length !== 2 || (input.outcome !== 'no_action' && input.outcome !== 'action_taken') ||
        !validOperatorReference(input.reference)) return fail(400, 'invalid_report_decision');
    const { outcome, reference } = input as { outcome: 'no_action' | 'action_taken'; reference: string };
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (person?.status !== 'active' || !grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const row = (await db.query<ReportRow>('SELECT * FROM organization_invitation_reports WHERE id=$1 FOR UPDATE', [reportId])).rows[0];
      if (!row) return fail(404, 'invitation_report_not_found');
      if ([row.inviter_person_id, row.reporter_person_id].includes(actor.toLowerCase())) return fail(403, 'own_report_decision_forbidden');
      if (row.status !== 'open') {
        if (row.status !== outcome || row.closed_by !== actor.toLowerCase() || row.reference !== reference) return fail(409, 'invitation_report_closed');
        await db.query('COMMIT');
        return { contract: adminInvitationReportsContract, report: view(row), changed: false };
      }
      const closed = (await db.query<ReportRow>(`UPDATE organization_invitation_reports SET status=$2,closed_at=clock_timestamp(),closed_by=$3,reference=$4
        WHERE id=$1 RETURNING *`, [row.id, outcome, actor, reference])).rows[0]!;
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'invitation_report',$3,$4)`, [actor, `invitation_report.${outcome}`, row.id, reference]);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminInvitationReportsContract, report: view(closed), changed: true };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
