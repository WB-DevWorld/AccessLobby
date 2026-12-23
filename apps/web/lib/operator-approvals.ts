import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid, validOperatorRole, type AdminAccess, type OperatorRole } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { validPersonReference } from './person-controls-model';

/** ROL-002: high-risk operator actions that wait for a second operator. */
export const operatorApprovalsContract = 'accesslobby.operator-approvals.v0.1';
export type WaitingRequest = { id: string; requestedBy: string; requestedAt: string; expiresAt: string; reference: string };
export type SecondPerson = { required: boolean; waiting: (WaitingRequest & { yours: boolean; same: boolean }) | null };
export type RoleApproval = { personId: string; operation: 'grant' | 'revoke'; role: OperatorRole; lastDay: string | null };
export type OperatorApproval = WaitingRequest & { yours: boolean; canClose: boolean } &
  ({ kind: 'role_change'; details: RoleApproval } | { kind: 'account_deletion'; details: { requestId: string; personId: string } });

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
function waiting(value: unknown): WaitingRequest | null {
  if (!record(value) || !adminUuid(value.id) || !adminUuid(value.requestedBy) || !date(value.requestedAt) || !date(value.expiresAt) || !validPersonReference(value.reference)) return null;
  return { id: value.id, requestedBy: value.requestedBy, requestedAt: value.requestedAt, expiresAt: value.expiresAt, reference: value.reference };
}
/** undefined when malformed; null when no second person can apply. */
export function parseSecondPerson(value: unknown): SecondPerson | null | undefined {
  if (value === null) return null;
  if (!record(value) || typeof value.required !== 'boolean') return undefined;
  if (value.waiting === null) return { required: value.required, waiting: null };
  const row = waiting(value.waiting), raw = value.waiting as Record<string, unknown>;
  return row && typeof raw.yours === 'boolean' && typeof raw.same === 'boolean' ? { required: value.required, waiting: { ...row, yours: raw.yours, same: raw.same } } : undefined;
}
export function parseOperatorApprovals(value: unknown): { approvalDays: number; truncated: boolean; requests: OperatorApproval[] } | null {
  if (!record(value) || value.contract !== operatorApprovalsContract || !Number.isSafeInteger(value.approvalDays) || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.requests) || value.requests.length > 100) return null;
  const requests: OperatorApproval[] = [];
  for (const item of value.requests) {
    const row = waiting(item);
    if (!row || !record(item) || typeof item.yours !== 'boolean' || typeof item.canClose !== 'boolean' || !record(item.details) || !adminUuid(item.details.personId)) return null;
    const base = { ...row, yours: item.yours, canClose: item.canClose }, d = item.details, personId = d.personId as string;
    if (item.kind === 'role_change' && (d.operation === 'grant' || d.operation === 'revoke') && validOperatorRole(d.role) &&
        (d.lastDay === null || (typeof d.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.lastDay)))) {
      requests.push({ ...base, kind: 'role_change', details: { personId, operation: d.operation, role: d.role, lastDay: d.lastDay } });
    } else if (item.kind === 'account_deletion' && adminUuid(d.requestId)) requests.push({ ...base, kind: 'account_deletion', details: { requestId: d.requestId, personId } });
    else return null;
  }
  return { approvalDays: value.approvalDays as number, truncated: value.truncated, requests };
}

export const approvalNotices: Record<string, string> = {
  withdrawn: 'Request withdrawn. Nothing was changed.',
  declined: 'Request declined. Nothing was changed.',
  approval_closed: 'That request was already closed or has lapsed.',
  approval_not_found: 'That request was not found.',
  invalid_approval_change: 'Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.',
  unavailable: 'The result could not be confirmed. Check the list before trying again.',
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const page = '/admin/approvals', headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);

export async function handleApprovalClose(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  const form = await boundedForm(request), keys = ['approvalId', 'reference'];
  if (!form || keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key)) || !adminUuid(form.get('approvalId'))) return error('Invalid change', 400);
  const id = form.get('approvalId')!, reference = form.get('reference')?.trim();
  let notice = 'unavailable';
  if (!validPersonReference(reference)) notice = 'invalid_approval_change';
  else try {
    const response = await dependencies.api(`/v1/admin/approvals/${id}/close`, { method: 'POST', body: { reference } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, body)) return operatorStepUpRedirect(page);
    if (response.status === 403) return error('You cannot close this request', 403);
    if (response.ok && record(body) && body.contract === operatorApprovalsContract && body.id === id && (body.status === 'withdrawn' || body.status === 'declined')) notice = body.status;
    else if (!response.ok && record(body) && typeof body.error === 'string' && Object.hasOwn(approvalNotices, body.error)) notice = body.error;
  } catch { /* A lost response does not establish whether the change committed. */ }
  return new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
}
