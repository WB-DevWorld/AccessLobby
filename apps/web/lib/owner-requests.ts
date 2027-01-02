import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { readInvitationForm } from './organization-invitation-action';
import { workspacePath, workspaceUuid } from './organization-workspace';
import { dnsWait } from './dns-wait';

/** OWN-003: an administrator asks to become an owner when every owner is gone. */
export const ownerRequestContract = 'accesslobby.owner-request.v0.1';
export type OwnerRequestStatus = 'proof' | 'proven' | 'waiting' | 'completed' | 'undone' | 'withdrawn' | 'objected' | 'owner_active' |
  'code_refused' | 'declined' | 'expired';
export type OwnerContactKind = 'billing' | 'technical' | 'security';
export type OwnerRequestAction = 'check_website' | 'enter_code' | 'withdraw' | 'object' | 'undo';
export type OwnerRequestPolicy = { administratorDays: number; proofDays: number; waitDays: number; approvals: number; undoDays: number };
export type OwnerRequestFacts = { id: string; status: OwnerRequestStatus; proof: { kind: 'website' | 'contact'; target: string }; askedBy: string;
  requestedAt: string; expiresAt: string; codeSentAt: string | null; provenAt: string | null; notifiedAt: string | null; waitEndsAt: string | null;
  completedAt: string | null; undoUntil: string | null; closedAt: string | null };
export type OwnerRequest = OwnerRequestFacts & { askedByYou: boolean; attemptsLeft: number; dns: { host: string; value: string } | null; actions: OwnerRequestAction[] };
export type OwnerRequestState = { viewerRole: 'owner' | 'administrator'; policy: OwnerRequestPolicy; twoStepConfirmed: boolean; canAskFrom: string | null;
  proofs: { websites: { applicationId: string; name: string; host: string }[]; contacts: OwnerContactKind[] } | null; request: OwnerRequest | null };

export const ownerContactLabels: Record<OwnerContactKind, string> = { billing: 'billing contact', technical: 'technical contact', security: 'security contact' };
const statuses: readonly OwnerRequestStatus[] = ['proof', 'proven', 'waiting', 'completed', 'undone', 'withdrawn', 'objected', 'owner_active', 'code_refused', 'declined', 'expired'];
const actions: readonly OwnerRequestAction[] = ['check_website', 'enter_code', 'withdraw', 'object', 'undo'];
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const days = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 366;
const contact = (value: unknown): value is OwnerContactKind => typeof value === 'string' && Object.hasOwn(ownerContactLabels, value);

export const ownerRequestIsOpen = (request: { status: OwnerRequestStatus }) => ['proof', 'proven', 'waiting'].includes(request.status);
export function parseOwnerRequestPolicy(value: unknown): OwnerRequestPolicy | null {
  if (!record(value) || !days(value.administratorDays) || !days(value.proofDays) || !days(value.waitDays) || !days(value.approvals) || !days(value.undoDays)) return null;
  return { administratorDays: value.administratorDays, proofDays: value.proofDays, waitDays: value.waitDays, approvals: value.approvals, undoDays: value.undoDays };
}
/** The dates must fit the status, so a page never shows a wait or a way back that does not exist. */
export function parseOwnerRequestFacts(value: unknown): OwnerRequestFacts | null {
  if (!record(value) || !workspaceUuid(value.id) || !statuses.includes(value.status as OwnerRequestStatus) || !record(value.proof) ||
      !(value.proof.kind === 'website' ? text(value.proof.target, 253) : value.proof.kind === 'contact' && contact(value.proof.target)) ||
      !workspaceUuid(value.askedBy) || !date(value.requestedAt) || !date(value.expiresAt)) return null;
  const at: Record<string, string | null> = {};
  for (const key of ['codeSentAt', 'provenAt', 'notifiedAt', 'waitEndsAt', 'completedAt', 'undoUntil', 'closedAt']) {
    const item = value[key];
    if (item !== null && !date(item)) return null;
    at[key] = item;
  }
  const status = value.status as OwnerRequestStatus;
  if ((at.closedAt === null) !== ownerRequestIsOpen({ status }) || status === 'waiting' && !at.waitEndsAt || status === 'completed' && !at.undoUntil) return null;
  return { id: value.id.toLowerCase(), status, proof: { kind: value.proof.kind as 'website' | 'contact', target: value.proof.target as string }, askedBy: value.askedBy.toLowerCase(),
    requestedAt: value.requestedAt, expiresAt: value.expiresAt, codeSentAt: at.codeSentAt!, provenAt: at.provenAt!, notifiedAt: at.notifiedAt!, waitEndsAt: at.waitEndsAt!,
    completedAt: at.completedAt!, undoUntil: at.undoUntil!, closedAt: at.closedAt! };
}

export function parseOwnerRequestState(value: unknown, organizationId: string): OwnerRequestState | null {
  if (!record(value) || value.contract !== ownerRequestContract || value.organizationId !== organizationId.toLowerCase() ||
      (value.viewerRole !== 'owner' && value.viewerRole !== 'administrator') || typeof value.twoStepConfirmed !== 'boolean' ||
      !(value.canAskFrom === null || date(value.canAskFrom))) return null;
  const policy = parseOwnerRequestPolicy(value.policy);
  if (!policy) return null;
  let proofs: OwnerRequestState['proofs'] = null;
  if (value.proofs !== null) {
    if (!record(value.proofs) || !Array.isArray(value.proofs.websites) || value.proofs.websites.length > 50 || !Array.isArray(value.proofs.contacts) ||
        !value.proofs.contacts.every(contact) || !value.proofs.websites.every(item => record(item) && workspaceUuid(item.applicationId) && text(item.name, 120) && text(item.host, 253))) return null;
    proofs = { websites: value.proofs.websites.map(item => ({ applicationId: item.applicationId, name: item.name, host: item.host })), contacts: value.proofs.contacts };
  }
  let request: OwnerRequest | null = null;
  if (value.request !== null) {
    const facts = parseOwnerRequestFacts(value.request), item = value.request;
    if (!facts || !record(item) || typeof item.askedByYou !== 'boolean' || typeof item.attemptsLeft !== 'number' || !Number.isSafeInteger(item.attemptsLeft) || item.attemptsLeft < 0 ||
        !(item.dns === null || record(item.dns) && text(item.dns.host, 253) && text(item.dns.value, 160)) ||
        !Array.isArray(item.actions) || !item.actions.every(action => actions.includes(action))) return null;
    request = { ...facts, askedByYou: item.askedByYou, attemptsLeft: item.attemptsLeft,
      dns: item.dns === null ? null : { host: (item.dns as { host: string }).host, value: (item.dns as { value: string }).value }, actions: item.actions };
  }
  return { viewerRole: value.viewerRole, policy, twoStepConfirmed: value.twoStepConfirmed, canAskFrom: value.canAskFrom, proofs, request };
}

export const ownerRequestPath = (organizationId: string) => `${workspacePath(organizationId)}/new-owner`;
/** Document navigation: sign-in asks for the second step, or helps to set one up, and comes back to this page only. */
export const ownerConfirmHref = (organizationId: string) => `/auth/login?${new URLSearchParams({ intent: 'confirm', returnTo: ownerRequestPath(organizationId) })}`;

export async function loadOwnerRequest(organizationId: string, api: (path: string) => Promise<Response>):
  Promise<{ state: 'ready'; data: OwnerRequestState } | { state: 'signed-out' | 'not-allowed' | 'unavailable' }> {
  try {
    const response = await api(`/v1/organizations/${organizationId}/owner-request`);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 403 || response.status === 404) return { state: 'not-allowed' };
    const data = response.status === 200 ? parseOwnerRequestState(await response.json(), organizationId) : null;
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch (error) { return { state: error instanceof Error && error.message === 'signed_out' ? 'signed-out' : 'unavailable' }; }
}

type Notice = { text: string; role: 'status' | 'alert' };
const good = (value: string): Notice => ({ text: value, role: 'status' }), bad = (value: string): Notice => ({ text: value, role: 'alert' });
export const ownerRequestNotices: Record<string, Notice> = {
  asked: good('Your request is open. Now prove that you act for this organization, as described below.'),
  proven: good('Proof accepted. An operator now writes to the owner.'),
  withdraw: good('Request withdrawn. Nothing has changed.'),
  object: good('Request stopped. The owners stay as they are.'),
  undo: good('Undone. The person who asked is an administrator again.'),
  website_not_found: bad(`We could not find the record yet. ${dnsWait} Check the name and the value, then try again.`),
  code_wrong: bad('That is not the code. Check it with the person who received the email.'),
  code_refused: bad('The code was wrong too many times, so this request has ended. You can start again.'),
  proof_required: bad('Choose how to prove that you act for this organization.'),
  code_required: bad('Enter the code from the email.'),
  second_step_required: bad('Confirm with your second sign-in step first. Nothing was saved.'),
  administrator_too_new: bad('You have not been an administrator here for long enough yet.'),
  already_an_owner: bad('You are already an owner of this organization.'),
  owner_request_open: bad('A request is already open, or a recent change can still be undone.'),
  account_merge_open: bad('Your account is being joined with another one, or that can still be undone. You can ask once that is over.'),
  owner_request_limit: bad('This organization has had too many requests lately. Try again later, or ask AccessLobby support.'),
  proof_not_available: bad('That proof can no longer be used, because the address or the contact has changed. Choose another one.'),
  owner_request_changed: bad('This request changed while you were reading. Check it below.'),
  owner_request_not_found: bad('That request is no longer available.'),
  dns_unavailable: bad('The DNS service did not answer, so nothing was checked. Try again in a few minutes.'),
  unavailable: bad('The result could not be confirmed. Check this page before trying again.'),
};

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** POST /organizations/[id]/new-owner/action. `proof` is `website:<application ID>` or `contact:<kind>`. */
export async function handleOwnerRequestAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase(), page = ownerRequestPath(id);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await readInvitationForm(request), intent = form?.get('intent') ?? '';
  const keys = intent === 'ask' ? ['intent', 'proof'] : intent === 'enter_code' ? ['intent', 'requestId', 'code'] : ['intent', 'requestId'];
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  if (form && intent === 'ask' && !form.has('proof') && [...form.keys()].length === 1) return back('proof_required');
  if (!form || intent !== 'ask' && !actions.includes(intent as OwnerRequestAction) || keys.some(key => form.getAll(key).length !== 1) ||
      [...form.keys()].some(key => !keys.includes(key))) return error('Invalid request', 400);
  const requestId = form.get('requestId'), code = form.get('code')?.trim();
  const [kind, target, more] = (form.get('proof') ?? '').split(':');
  if (more !== undefined || (intent === 'ask' ? !(kind === 'website' && workspaceUuid(target) || kind === 'contact' && contact(target)) : !workspaceUuid(requestId)) ||
      (code?.length ?? 0) > 40) return error('Invalid request', 400);
  if (intent === 'enter_code' && !code) return back('code_required');
  try {
    const path = `/v1/organizations/${id}/owner-request`;
    const response = intent === 'ask' ? await dependencies.api(path, { method: 'POST', body: kind === 'website' ? { website: target } : { contact: target } })
      : await dependencies.api(`${path}/actions`, { method: 'POST', body: { action: intent, requestId, ...(intent === 'enter_code' ? { code } : {}) } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (record(value) && typeof value.error === 'string' && Object.hasOwn(ownerRequestNotices, value.error)) return back(value.error);
      return response.status === 403 ? error('Current organization access required', 403) : back('unavailable');
    }
    const now = parseOwnerRequestState(value, id)?.request;
    if (!now || !record(value)) return back('unavailable');
    if (intent === 'ask') return back(now.askedByYou && now.status === 'proof' ? 'asked' : 'unavailable');
    if (value.action !== intent || now.id !== requestId!.toLowerCase() || typeof value.accepted !== 'boolean') return back('unavailable');
    if (intent === 'check_website' || intent === 'enter_code') {
      if (value.accepted) return back(now.status === 'proven' ? 'proven' : 'unavailable');
      return back(intent === 'check_website' ? 'website_not_found' : now.status === 'code_refused' ? 'code_refused' : 'code_wrong');
    }
    return back(now.status === { withdraw: 'withdrawn', object: 'objected', undo: 'undone' }[intent as 'withdraw' | 'object' | 'undo'] ? intent : 'unavailable');
  } catch { /* A lost reply does not say whether it was saved. */ }
  return back('unavailable');
}
