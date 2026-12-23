import { actionFailurePage } from './action-failure';
import type { AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { validDeletionReference as validReference } from './admin-deletion-requests';
import { invitationId, invitationReportReasons, type InvitationReportReason } from './invitation-links';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { readInvitationForm } from './organization-invitation-action';

/** INV-002: the operator queue of reported organization invitations. */
export const adminInvitationReportsContract = 'accesslobby.admin-invitation-reports.v0.1';
export type ReportStatus = 'open' | 'no_action' | 'action_taken';
export type InvitationReport = { id: string; status: ReportStatus; reason: InvitationReportReason; createdAt: string; closedAt: string | null;
  organization: { id: string; name: string; status: 'active' | 'suspended'; createdAt: string; reports: number };
  inviter: { personId: string; name: string | null; status: 'active' | 'suspended'; reports: number }; reporterPersonId: string; reference: string | null };
export type InvitationReports = { status: 'open' | 'closed'; canManage: boolean; historyDays: number; reports: InvitationReport[]; nextCursor: string | null };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const status = (value: unknown): value is 'active' | 'suspended' => value === 'active' || value === 'suspended';

export function parseInvitationReports(value: unknown): InvitationReports | null {
  if (!record(value) || value.contract !== adminInvitationReportsContract || (value.status !== 'open' && value.status !== 'closed') ||
      typeof value.canManage !== 'boolean' || !count(value.historyDays) || !Array.isArray(value.reports) || value.reports.length > 25 ||
      !(value.nextCursor === null || invitationId(value.nextCursor))) return null;
  const reports: InvitationReport[] = [];
  for (const item of value.reports) {
    if (!record(item) || !invitationId(item.id) || !['open', 'no_action', 'action_taken'].includes(String(item.status)) ||
        typeof item.reason !== 'string' || !Object.hasOwn(invitationReportReasons, item.reason) || !date(item.createdAt) ||
        !(item.closedAt === null || date(item.closedAt)) || (item.status === 'open') !== (item.closedAt === null) ||
        !invitationId(item.reporterPersonId) || !(item.reference === null || validReference(item.reference))) return null;
    const org = item.organization, inviter = item.inviter;
    if (!record(org) || !invitationId(org.id) || typeof org.name !== 'string' || !status(org.status) || !date(org.createdAt) || !count(org.reports) ||
        !record(inviter) || !invitationId(inviter.personId) || !(inviter.name === null || typeof inviter.name === 'string') ||
        !status(inviter.status) || !count(inviter.reports)) return null;
    reports.push({ id: item.id, status: item.status as ReportStatus, reason: item.reason as InvitationReportReason, createdAt: item.createdAt,
      closedAt: item.closedAt, organization: { id: org.id, name: org.name, status: org.status, createdAt: org.createdAt, reports: org.reports },
      inviter: { personId: inviter.personId, name: inviter.name, status: inviter.status, reports: inviter.reports },
      reporterPersonId: item.reporterPersonId, reference: item.reference });
  }
  return { status: value.status, canManage: value.canManage, historyDays: value.historyDays, reports, nextCursor: value.nextCursor };
}

export const reportDecisionNotices: Record<string, string> = {
  no_action: 'Report closed. No action was needed.',
  action_taken: 'Report closed. Action was recorded as taken.',
  unchanged: 'That decision was already recorded.',
  invitation_report_closed: 'That report was already closed. Check the closed list.',
  invitation_report_not_found: 'That report was not found.',
  own_report_decision_forbidden: 'Another identity operator must decide a report that involves you.',
  invalid_report_decision: 'Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.',
  unavailable: 'The result could not be confirmed. Check the list before retrying.',
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const page = '/admin/invitation-reports';
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, code: number) => actionFailurePage(text, code, headers);

export async function handleReportDecision(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return error('Person administration access required', 403);
  const form = await readInvitationForm(request), keys = ['reportId', 'outcome', 'reference'];
  if (!form || keys.some(key => form.getAll(key).length !== 1) || [...form.keys()].some(key => !keys.includes(key))) return error('Invalid decision', 400);
  const reportId = form.get('reportId'), outcome = form.get('outcome'), reference = form.get('reference')?.trim();
  if (!invitationId(reportId) || (outcome !== 'no_action' && outcome !== 'action_taken')) return error('Invalid decision', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  if (!validReference(reference)) return back('invalid_report_decision');
  try {
    const response = await dependencies.api(`/v1/admin/invitation-reports/${reportId}/decision`, { method: 'POST', body: { outcome, reference } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(page);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.status === 403 && code !== 'own_report_decision_forbidden') return error('Person administration access required', 403);
    if (!response.ok) return back(Object.hasOwn(reportDecisionNotices, code) ? code : 'unavailable');
    if (record(value) && value.contract === adminInvitationReportsContract && typeof value.changed === 'boolean' &&
        record(value.report) && value.report.id === reportId && value.report.status === outcome) return back(value.changed ? outcome : 'unchanged');
  } catch { /* A lost response does not establish whether the transaction committed. */ }
  return back('unavailable');
}
