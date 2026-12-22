import { actionFailurePage } from './action-failure';
import { parseRecoveryPolicy, parseRecoveryRequest, recoveryForm, recoveryRequestId, type RecoveryPolicy, type RecoveryRequest } from './account-recovery';
import type { AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

/** REC-001: the operators' queue of account recovery requests. */
export const adminRecoveryRequestsContract = 'accesslobby.admin-recovery-requests.v0.1';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);

export type RecoveryApproval = { by: string; at: string; reference: string };
export type AdminRecoveryRequest = RecoveryRequest & { personId: string; personStatus: 'active' | 'suspended'; protectedOperator: boolean;
  signInIds: string[]; keySavedAt: string; notifiedAt: string | null; approvals: RecoveryApproval[]; approvedByYou: boolean; closedBy: string | null; reference: string | null };
export type AdminRecoveryRequests = { status: 'open' | 'closed'; canManage: boolean; policy: RecoveryPolicy; requests: AdminRecoveryRequest[]; nextCursor: string | null };

export function parseAdminRecoveryRequests(value: unknown): AdminRecoveryRequests | null {
  if (!record(value) || value.contract !== adminRecoveryRequestsContract || (value.status !== 'open' && value.status !== 'closed') ||
      typeof value.canManage !== 'boolean' || !Array.isArray(value.requests) || value.requests.length > 25 ||
      !(value.nextCursor === null || recoveryRequestId(value.nextCursor))) return null;
  const policy = parseRecoveryPolicy(value.policy), requests: AdminRecoveryRequest[] = [];
  if (!policy) return null;
  for (const item of value.requests) {
    const base = parseRecoveryRequest(item);
    if (!base || !record(item) || !recoveryRequestId(item.personId) || (item.personStatus !== 'active' && item.personStatus !== 'suspended') ||
        typeof item.protectedOperator !== 'boolean' || typeof item.approvedByYou !== 'boolean' || !date(item.keySavedAt) ||
        !Array.isArray(item.signInIds) || item.signInIds.length > 20 || !item.signInIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 255) ||
        !(item.notifiedAt === null || date(item.notifiedAt)) || !(item.closedBy === null || recoveryRequestId(item.closedBy)) ||
        !(item.reference === null || reference(item.reference)) || !Array.isArray(item.approvals) || item.approvals.length > 10 ||
        !item.approvals.every(entry => record(entry) && recoveryRequestId(entry.by) && date(entry.at) && reference(entry.reference))) return null;
    requests.push({ ...base, personId: item.personId, personStatus: item.personStatus, protectedOperator: item.protectedOperator, signInIds: item.signInIds as string[], keySavedAt: item.keySavedAt,
      notifiedAt: item.notifiedAt as string | null, approvals: item.approvals as RecoveryApproval[], approvedByYou: item.approvedByYou,
      closedBy: item.closedBy as string | null, reference: item.reference as string | null });
  }
  return { status: value.status, canManage: value.canManage, policy, requests, nextCursor: value.nextCursor as string | null };
}

export const recoveryDecisionNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  notice_sent: { text: 'Notice recorded. The waiting time has started.', role: 'status' },
  approve: { text: 'Your approval was recorded.', role: 'status' },
  complete: { text: 'Recovery completed. Every earlier sign-in of this person has ended.', role: 'status' },
  decline: { text: 'Request declined. The person’s account is unchanged.', role: 'status' },
  unchanged: { text: 'That step was already recorded.', role: 'status' },
  invalid_recovery_decision: { text: 'Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.', role: 'alert' },
  invalid_recovery_email: { text: 'Enter the complete new email address the person wrote from.', role: 'alert' },
  recovery_email_mismatch: { text: 'That is not the address the key holder entered. Do not continue with this sender. Check the spelling, or decline.', role: 'alert' },
  recovery_notice_required: { text: 'First write to the old email address and record it.', role: 'alert' },
  recovery_wait_not_over: { text: 'The waiting time is not over yet.', role: 'alert' },
  recovery_second_operator_required: { text: 'You have already approved. A different operator must give the next approval.', role: 'alert' },
  recovery_approvals_required: { text: 'This request does not have enough approvals yet.', role: 'alert' },
  recovery_request_closed: { text: 'That request has already ended. Check the closed list.', role: 'alert' },
  recovery_request_not_found: { text: 'That request was not found.', role: 'alert' },
  recovery_person_suspended: { text: 'This person is suspended, so the account cannot be recovered. Decline, or settle the suspension first.', role: 'alert' },
  protected_operator_person: { text: 'This person holds an operator role. Use the private operator recovery procedure instead.', role: 'alert' },
  self_recovery_decision_forbidden: { text: 'Other operators must handle your own request.', role: 'alert' },
  unavailable: { text: 'The result could not be confirmed. Check the list before retrying.', role: 'alert' },
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const page = '/admin/recovery-requests', decisions = ['notice_sent', 'approve', 'complete', 'decline'];
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);

export async function handleRecoveryDecision(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return error('Person administration access required', 403);
  const form = await recoveryForm(request), action = form?.get('action') ?? '';
  const keys = ['requestId', 'action', 'reference', ...(action === 'approve' ? ['newEmail'] : [])];
  if (!form || !decisions.includes(action) || keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key)) ||
      !recoveryRequestId(form.get('requestId'))) return error('Invalid decision', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  const change = form.get('reference')!.trim(), requestId = form.get('requestId')!;
  if (!reference(change)) return back('invalid_recovery_decision');
  try {
    const response = await dependencies.api(`/v1/admin/recovery-requests/${requestId}/decision`, { method: 'POST',
      body: { action, reference: change, ...(action === 'approve' ? { newEmail: form.get('newEmail')!.trim() } : {}) } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(page);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.ok && record(value) && value.contract === adminRecoveryRequestsContract && value.action === action && typeof value.changed === 'boolean' &&
        parseRecoveryRequest(value.request)?.id === requestId) return back(value.changed ? action : 'unchanged');
    if (!response.ok && Object.hasOwn(recoveryDecisionNotices, code)) return back(code);
    if (response.status === 403) return error('Person administration access required', 403);
  } catch { /* A lost response does not establish whether the transaction committed. */ }
  return back('unavailable');
}
