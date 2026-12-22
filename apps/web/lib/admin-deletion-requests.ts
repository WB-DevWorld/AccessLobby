import { actionFailurePage } from './action-failure';
import type { AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { deletionRequestId, parseDeletionRequest, type DeletionRequest } from './account-deletion';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

/** DAT-001: the operator queue of AccessLobby account deletion requests. */
export const adminDeletionRequestsContract = 'accesslobby.admin-deletion-requests.v0.1';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const validDeletionReference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
const cursor = (value: unknown): value is string => typeof value === 'string' && value.length <= 80 && /^[0-9TZ:.-]+_[0-9a-f-]{36}$/.test(value);

export type AdminDeletionRequest = DeletionRequest & { personId: string; personStatus: 'active' | 'suspended'; protectedOperator: boolean;
  organizationCount: number; ownedOrganizationCount: number; applicationCount: number; closedBy: string | null; reference: string | null };
export type AdminDeletionRequests = { status: 'requested' | 'closed'; canManage: boolean; dueDays: number; requests: AdminDeletionRequest[]; nextCursor: string | null };

export function parseAdminDeletionRequests(value: unknown): AdminDeletionRequests | null {
  if (!record(value) || value.contract !== adminDeletionRequestsContract || (value.status !== 'requested' && value.status !== 'closed') ||
      typeof value.canManage !== 'boolean' || !count(value.dueDays) || !Array.isArray(value.requests) || value.requests.length > 25 ||
      !(value.nextCursor === null || cursor(value.nextCursor))) return null;
  const requests: AdminDeletionRequest[] = [];
  for (const item of value.requests) {
    const base = parseDeletionRequest(item);
    if (!base || !record(item) || !deletionRequestId(item.personId) || (item.personStatus !== 'active' && item.personStatus !== 'suspended') ||
        typeof item.protectedOperator !== 'boolean' || !count(item.organizationCount) || !count(item.ownedOrganizationCount) ||
        !count(item.applicationCount) || !(item.closedBy === null || deletionRequestId(item.closedBy)) ||
        !(item.reference === null || validDeletionReference(item.reference))) return null;
    requests.push({ ...base, personId: item.personId, personStatus: item.personStatus, protectedOperator: item.protectedOperator,
      organizationCount: item.organizationCount, ownedOrganizationCount: item.ownedOrganizationCount, applicationCount: item.applicationCount,
      closedBy: item.closedBy as string | null, reference: item.reference as string | null });
  }
  return { status: value.status, canManage: value.canManage, dueDays: value.dueDays, requests, nextCursor: value.nextCursor as string | null };
}

export const deletionDecisionNotices: Record<string, string> = {
  completed: 'Request completed. The person is suspended and their app sessions ended. Finish the runbook steps in the private sign-in console.',
  declined: 'Request declined. The person’s account is unchanged.',
  unchanged: 'That decision was already recorded.',
  deletion_request_closed: 'That request was already closed. Check the closed list.',
  deletion_request_not_found: 'That request was not found.',
  protected_operator_person: 'This person still holds an operator role. Revoke their roles first, then complete the request.',
  self_deletion_decision_forbidden: 'Another identity operator must decide your own request.',
  invalid_deletion_decision: 'Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.',
  unavailable: 'The result could not be confirmed. Check the list before retrying.',
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const page = '/admin/deletion-requests';
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });

async function formBody(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength; if (length > 2048) { await reader.cancel(); return null; } chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}

export async function handleDeletionDecision(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return error('Person administration access required', 403);
  const form = await formBody(request), keys = ['requestId', 'decision', 'reference'];
  if (!form || keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key))) return error('Invalid decision', 400);
  const requestId = form.get('requestId'), decision = form.get('decision'), reference = form.get('reference')?.trim();
  if (!deletionRequestId(requestId) || (decision !== 'completed' && decision !== 'declined')) return error('Invalid decision', 400);
  if (!validDeletionReference(reference)) return redirect(`${page}?notice=invalid_deletion_decision`, expectedOrigin);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/deletion-requests/${requestId}/decision`, { method: 'POST', body: { decision, reference } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(page);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.status === 403 && code !== 'self_deletion_decision_forbidden') return error('Person administration access required', 403);
    if (response.ok && record(value) && value.contract === adminDeletionRequestsContract && typeof value.changed === 'boolean') {
      const result = parseDeletionRequest(value.request);
      if (result?.id === requestId && result.status === decision) notice = value.changed ? decision : 'unchanged';
    } else if (!response.ok && Object.hasOwn(deletionDecisionNotices, code)) notice = code;
  } catch { /* A lost response does not establish whether the transaction committed. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
