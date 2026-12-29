import { actionFailurePage } from './action-failure';
import { recoveryForm } from './account-recovery';
import { adminUuid, type AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { parseOwnerRequestFacts, parseOwnerRequestPolicy, type OwnerRequestFacts, type OwnerRequestPolicy } from './owner-requests';

/** OWN-003: the operators' queue of requests for a new owner. */
export const adminOwnerRequestsContract = 'accesslobby.admin-owner-requests.v0.1';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const standing = (value: unknown): value is 'active' | 'suspended' => value === 'active' || value === 'suspended';

export type AdminOwnerRequest = OwnerRequestFacts & { organizationId: string; organizationName: string; organizationStatus: 'active' | 'suspended'; people: number;
  askerStatus: 'active' | 'suspended'; administratorSince: string | null; website: { applicationId: string; name: string; addedByAsker: boolean } | null;
  contact: { email: string; code: string } | null; owners: { personId: string; status: 'active' | 'suspended'; signInIds: string[] }[];
  approvals: { by: string; at: string; reference: string }[]; approvedByYou: boolean; ownCompany: boolean; closedBy: string | null; reference: string | null };
export type AdminOwnerRequests = { status: 'open' | 'closed'; canManage: boolean; policy: OwnerRequestPolicy; requests: AdminOwnerRequest[]; nextCursor: string | null };

export function parseAdminOwnerRequests(value: unknown): AdminOwnerRequests | null {
  if (!record(value) || value.contract !== adminOwnerRequestsContract || (value.status !== 'open' && value.status !== 'closed') ||
      typeof value.canManage !== 'boolean' || !Array.isArray(value.requests) || value.requests.length > 25 || !(value.nextCursor === null || adminUuid(value.nextCursor))) return null;
  const policy = parseOwnerRequestPolicy(value.policy), requests: AdminOwnerRequest[] = [];
  if (!policy) return null;
  for (const item of value.requests) {
    const base = parseOwnerRequestFacts(item);
    if (!base || !record(item) || !adminUuid(item.organizationId) || !text(item.organizationName, 120) || !standing(item.organizationStatus) || !standing(item.askerStatus) ||
        typeof item.people !== 'number' || !Number.isSafeInteger(item.people) || item.people < 0 || !(item.administratorSince === null || date(item.administratorSince)) ||
        !(item.website === null || record(item.website) && adminUuid(item.website.applicationId) && text(item.website.name, 120) && typeof item.website.addedByAsker === 'boolean') ||
        !(item.contact === null || record(item.contact) && text(item.contact.email, 254) && text(item.contact.code, 20)) ||
        !Array.isArray(item.owners) || !item.owners.every(owner => record(owner) && adminUuid(owner.personId) && standing(owner.status) &&
          Array.isArray(owner.signInIds) && owner.signInIds.length <= 20 && owner.signInIds.every(id => text(id, 255))) ||
        !Array.isArray(item.approvals) || item.approvals.length > 10 || !item.approvals.every(entry => record(entry) && adminUuid(entry.by) && date(entry.at) && reference(entry.reference)) ||
        typeof item.approvedByYou !== 'boolean' || typeof item.ownCompany !== 'boolean' || !(item.closedBy === null || adminUuid(item.closedBy)) ||
        !(item.reference === null || reference(item.reference))) return null;
    requests.push({ ...base, organizationId: item.organizationId.toLowerCase(), organizationName: item.organizationName, organizationStatus: item.organizationStatus, people: item.people,
      askerStatus: item.askerStatus, administratorSince: item.administratorSince, website: item.website as AdminOwnerRequest['website'], contact: item.contact as AdminOwnerRequest['contact'],
      owners: item.owners as AdminOwnerRequest['owners'], approvals: item.approvals as AdminOwnerRequest['approvals'], approvedByYou: item.approvedByYou, ownCompany: item.ownCompany,
      closedBy: item.closedBy, reference: item.reference });
  }
  return { status: value.status, canManage: value.canManage, policy, requests, nextCursor: value.nextCursor };
}

const good = (value: string) => ({ text: value, role: 'status' as const }), bad = (value: string) => ({ text: value, role: 'alert' as const });
export const ownerDecisionNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  code_sent: good('Recorded that the code was sent.'),
  notice_sent: good('Message to the owner recorded. The waiting time has started.'),
  approve: good('Your approval was recorded. A different operator must approve too.'),
  completed: good('Approved. The person who asked is now an owner. The earlier owner stays an owner and can undo this.'),
  decline: good('Request declined. The organization is unchanged.'),
  unchanged: good('That step was already recorded.'),
  invalid_owner_decision: bad('Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.'),
  own_company_forbidden: bad('You belong to this organization, so other operators must decide.'),
  owner_request_closed: bad('That request has already ended. Check the closed list.'),
  owner_request_not_found: bad('That request was not found.'),
  organization_suspended: bad('This organization is suspended. Settle that first, or decline.'),
  asker_not_administrator: bad('The person who asked is not an active administrator there any more. Decline the request.'),
  owner_request_step: bad('That step does not belong to this request now. Check it below.'),
  owner_contact_changed: bad('The contact was changed after the request, so it proves nothing any more. Decline the request.'),
  owner_proof_required: bad('The organization has not proven the request yet.'),
  owner_notice_required: bad('First write to the owner’s sign-in address and record it.'),
  owner_wait_not_over: bad('The waiting time is not over yet.'),
  owner_second_operator_required: bad('You have already approved. A different operator must give the next approval.'),
  unavailable: bad('The result could not be confirmed. Check the list before retrying.'),
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const page = '/admin/owner-requests', decisions = ['code_sent', 'notice_sent', 'approve', 'decline'], keys = ['requestId', 'action', 'reference'];
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);

export async function handleOwnerDecision(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return error('Person administration access required', 403);
  const form = await recoveryForm(request), action = form?.get('action') ?? '', requestId = form?.get('requestId');
  if (!form || !decisions.includes(action) || keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key)) ||
      !adminUuid(requestId)) return error('Invalid decision', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  const change = form.get('reference')!.trim();
  if (!reference(change)) return back('invalid_owner_decision');
  try {
    const response = await dependencies.api(`/v1/admin/owner-requests/${requestId}/decision`, { method: 'POST', body: { action, reference: change } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(page);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.ok && record(value) && value.contract === adminOwnerRequestsContract && value.action === action && typeof value.changed === 'boolean') {
      const now = parseOwnerRequestFacts(value.request);
      if (now?.id === requestId.toLowerCase()) return back(!value.changed ? 'unchanged' : action === 'approve' && now.status === 'completed' ? 'completed' : action);
    }
    if (!response.ok && Object.hasOwn(ownerDecisionNotices, code)) return back(code);
    if (response.status === 403) return error('Person administration access required', 403);
  } catch { /* A lost response does not establish whether the transaction committed. */ }
  return back('unavailable');
}
