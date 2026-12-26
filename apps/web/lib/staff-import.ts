import { actionFailurePage, oneTimeKeyPage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid, type AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

/** SCIM-001: a company's own staff directory adds and removes its people in its organization. */
export const staffImportContract = 'accesslobby.staff-import.v0.1';
export const adminStaffImportContract = 'accesslobby.admin-staff-import.v0.1';

export type StaffState = 'waiting' | 'expired' | 'declined' | 'withdrawn' | 'member' | 'left' | 'stopped';
export const staffStateText: Record<StaffState, { label: string; tone: 'success' | 'neutral' | 'warning' }> = {
  waiting: { label: 'Invited, waiting for an answer', tone: 'neutral' }, expired: { label: 'Invitation expired', tone: 'warning' },
  declined: { label: 'Declined the invitation', tone: 'warning' }, withdrawn: { label: 'Not invited', tone: 'warning' },
  member: { label: 'Member', tone: 'success' }, left: { label: 'No longer a member', tone: 'warning' },
  stopped: { label: 'Stopped by your directory', tone: 'neutral' } };
const states = Object.keys(staffStateText) as StaffState[];
/** These people are still in the company's directory but are not members and have nothing to answer. */
export const canInviteAgain = (state: StaffState) => ['expired', 'declined', 'withdrawn', 'left'].includes(state);

export type StaffKey = { id: string; createdBy: string; createdAt: string; expiresAt: string; lastUsedAt: string | null; canInvite: boolean };
export type StaffPerson = { id: string; email: string; state: StaffState; updatedAt: string; memberPersonId: string | null };
export type StaffImport = { address: string; domains: string[]; maxKeys: number; counts: Record<StaffState, number>; keys: StaffKey[];
  people: StaffPerson[]; nextCursor: string | null };
export type StaffImportQuery = { after?: string; state?: StaffState };
export type StaffImportNotice = { error?: string; notice?: string };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const domainList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 20 &&
  value.every(item => typeof item === 'string' && item.length <= 253 && /^[a-z0-9.-]+$/.test(item));
const keyPattern = /^alsi_[A-Za-z0-9_-]{43}$/;

export function staffImportQuery(value: Record<string, unknown>): { query: StaffImportQuery; shown: StaffImportNotice } | null {
  const query: StaffImportQuery = {}, shown: StaffImportNotice = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'after' && adminUuid(item)) query.after = item.toLowerCase();
    else if (key === 'state' && item === '') continue;
    else if (key === 'state' && states.includes(item as StaffState)) query.state = item as StaffState;
    else if ((key === 'error' || key === 'notice') && typeof item === 'string') shown[key] = item;
    else return null;
  }
  return { query, shown };
}

export const staffImportPath = (organizationId: string) => `/organizations/${organizationId.toLowerCase()}/staff-import`;
export function staffImportHref(organizationId: string, query: StaffImportQuery = {}): string {
  const search = new URLSearchParams(query);
  return `${staffImportPath(organizationId)}${search.size ? `?${search}` : ''}`;
}

export function parseStaffImport(value: unknown, organizationId: string): StaffImport | null {
  if (!record(value) || value.contract !== staffImportContract || value.organizationId !== organizationId || typeof value.address !== 'string' ||
      !/^https?:\/\/[^\s/]+\/scim\/v2$/.test(value.address) || !domainList(value.domains) || !count(value.maxKeys) || !record(value.counts) ||
      !Array.isArray(value.keys) || value.keys.length > 10 || !Array.isArray(value.people) || value.people.length > 25 ||
      !(value.nextCursor === null || adminUuid(value.nextCursor))) return null;
  const counts = value.counts;
  if (!states.every(state => count(counts[state]))) return null;
  const keys: StaffKey[] = [], people: StaffPerson[] = [];
  for (const item of value.keys) {
    if (!record(item) || !adminUuid(item.id) || !adminUuid(item.createdBy) || !date(item.createdAt) || !date(item.expiresAt) ||
        !(item.lastUsedAt === null || date(item.lastUsedAt)) || typeof item.canInvite !== 'boolean') return null;
    keys.push({ id: item.id, createdBy: item.createdBy, createdAt: item.createdAt, expiresAt: item.expiresAt, lastUsedAt: item.lastUsedAt, canInvite: item.canInvite });
  }
  for (const item of value.people) {
    if (!record(item) || !adminUuid(item.id) || typeof item.email !== 'string' || item.email.length > 254 || !states.includes(item.state as StaffState) ||
        !date(item.updatedAt) || !(item.memberPersonId === null || adminUuid(item.memberPersonId))) return null;
    people.push({ id: item.id, email: item.email, state: item.state as StaffState, updatedAt: item.updatedAt, memberPersonId: item.memberPersonId });
  }
  return { address: value.address, domains: value.domains, maxKeys: value.maxKeys, counts: Object.fromEntries(states.map(state => [state, counts[state]])) as StaffImport['counts'],
    keys, people, nextCursor: value.nextCursor };
}

export type StaffImportLoad = { state: 'ready'; data: StaffImport } | { state: 'signed-out' | 'forbidden' | 'off' | 'unavailable' };
export async function loadStaffImport(organizationId: string, query: StaffImportQuery, api: (path: string) => Promise<Response>): Promise<StaffImportLoad> {
  try {
    const search = new URLSearchParams(query);
    const response = await api(`/v1/organizations/${organizationId}/staff-import${search.size ? `?${search}` : ''}`);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 403) return { state: 'forbidden' };
    if (response.status === 404) return { state: 'off' };
    const data = response.status === 200 ? parseStaffImport(await response.json(), organizationId) : null;
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch (error) { return { state: error instanceof Error && error.message === 'signed_out' ? 'signed-out' : 'unavailable' }; }
}

export const staffImportErrors: Record<string, string> = {
  staff_key_limit: 'You already have the most keys you can have at once. End one you no longer use, then create a new one.',
  staff_key_not_found: 'That key had already ended.',
  staff_person_not_found: 'That person is no longer in your directory’s list.',
  staff_person_changed: 'That person’s state changed after this page loaded. Check the list before inviting them again.',
  staff_email_not_allowed: 'That address is not on one of your company’s approved email domains, so nobody was invited.',
  daily_invitation_limit: 'Today’s invitation limit is reached. Try again tomorrow.',
  staff_import_unavailable: 'Staff import is switched off for this organization.',
  too_many_changes: 'Too many changes in a short time. Wait a minute, then try again.',
  action_unconfirmed: 'The result could not be confirmed. Check the lists below before trying again.',
};
export const staffImportNotices: Record<string, string> = {
  key_ended: 'The key has ended. Your directory can no longer use it.',
  invited: 'A new invitation was made. It works for seven days.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const refuse = (text: string, status: number) => actionFailurePage(text, status, headers);
type OwnerDependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body?: object }) => Promise<Response> };
const ownerFields: Record<string, string[]> = { 'create-key': ['intent'], 'end-key': ['intent', 'keyId'], invite: ['intent', 'staffId'] };

/** The owner's three forms. A new key is only ever in the answer to its own request, never in a URL:
 * as JSON for the page's script, or as a small page for a browser without it. */
export async function handleStaffImportAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: OwnerDependencies): Promise<Response> {
  if (request.method !== 'POST') return refuse('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return refuse('Origin rejected', 403);
  if (!adminUuid(sourceId)) return refuse('Organization unavailable', 404);
  const id = sourceId.toLowerCase(), page = staffImportPath(id), script = request.headers.get('accept') === 'application/json';
  const redirect = (key: 'error' | 'notice', code: string) => new Response(null, { status: 303,
    headers: { ...headers, location: new URL(`${page}?${key}=${code}`, expectedOrigin).href } });
  const failed = (code: string) => script ? Response.json({ error: code }, { status: 409, headers }) : redirect('error', code);
  const signedOut = () => script ? Response.json({ error: 'signed_out' }, { status: 401, headers }) : actionNotSavedRedirect(page, expectedOrigin);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return refuse('Account unavailable', 503); }
  if (identity.state === 'signed-out') return signedOut();
  if (identity.state === 'restricted') return refuse('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return refuse('Account unavailable', 503);
  const form = await boundedForm(request), intent = form?.get('intent') ?? '';
  if (!form || !Object.hasOwn(ownerFields, intent) || [...form.keys()].some(key => !ownerFields[intent]!.includes(key)) ||
      ownerFields[intent]!.some(key => form.getAll(key).length !== 1)) return refuse('Invalid staff import action', 400);
  const target = form.get('keyId') ?? form.get('staffId');
  if (intent !== 'create-key' && !adminUuid(target)) return refuse('Invalid staff import action', 400);
  const base = `/v1/organizations/${id}/staff-import`;
  try {
    const response = intent === 'create-key' ? await dependencies.api(`${base}/keys`, { method: 'POST', body: {} }) :
      intent === 'end-key' ? await dependencies.api(`${base}/keys/${target!.toLowerCase()}`, { method: 'DELETE' }) :
        await dependencies.api(`${base}/people/${target!.toLowerCase()}/invite`, { method: 'POST', body: {} });
    if (response.status === 401) return signedOut();
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value) && value.contract === staffImportContract && value.organizationId === id) {
      if (intent === 'end-key' && value.ended === true) return redirect('notice', 'key_ended');
      if (intent === 'invite' && value.invited === true) return redirect('notice', 'invited');
      if (intent === 'create-key' && typeof value.key === 'string' && keyPattern.test(value.key) && date(value.expiresAt)) {
        return script ? Response.json({ key: value.key, expiresAt: value.expiresAt }, { headers }) : oneTimeKeyPage(value.key, page, headers);
      }
    } else if (!response.ok) {
      if (record(value) && typeof value.error === 'string' && Object.hasOwn(staffImportErrors, value.error)) return failed(value.error);
      if (response.status === 403) return refuse('Current organization access required', 403);
      if (response.status === 429) return failed('too_many_changes');
    }
  } catch { /* A lost answer does not say whether the change was made; the lists do. */ }
  return failed('action_unconfirmed');
}

export type AdminStaffImport = { available: boolean; status: 'on' | 'off'; domains: string[]; version: string; changedAt: string | null;
  changedBy: string | null; reference: string | null; canManage: boolean; liveKeys: number; people: number };
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
const version = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,17})$/.test(value);

export function parseAdminStaffImport(value: unknown, organizationId: string): AdminStaffImport | null {
  if (!record(value) || value.contract !== adminStaffImportContract || value.organizationId !== organizationId.toLowerCase() ||
      typeof value.available !== 'boolean' || (value.status !== 'on' && value.status !== 'off') || !domainList(value.domains) || !version(value.version) ||
      !(value.changedAt === null || date(value.changedAt)) || !(value.changedBy === null || adminUuid(value.changedBy)) ||
      !(value.reference === null || reference(value.reference)) || typeof value.canManage !== 'boolean' || !count(value.liveKeys) || !count(value.people) ||
      (value.status === 'on' && (!value.domains.length || value.version === '0'))) return null;
  return { available: value.available, status: value.status, domains: value.domains, version: value.version, changedAt: value.changedAt,
    changedBy: value.changedBy, reference: value.reference, canManage: value.canManage, liveKeys: value.liveKeys, people: value.people };
}

export const adminStaffImportNotices: Record<string, string> = {
  on: 'Saved: staff import is on for this organization, for the email domains shown.',
  off: 'Saved: staff import is off. Every key has ended. Members stay members.',
  operator_step_up_required: 'Changing staff import needs a fresh second sign-in step. Verify access, then try again.',
  stale_staff_import_change: 'Someone changed this setting after the page loaded. Nothing was saved. Review the current setting and try again.',
  invalid_staff_import_change: 'Check the change reference and try again.',
  invalid_staff_domains: 'Check the email domains. Write each one like example.com, with one on each line and up to 20.',
  staff_import_unavailable: 'Staff import is switched off for all of AccessLobby here, so it cannot be turned on for one organization.',
  organization_not_active: 'This organization is suspended, so staff import cannot be turned on.',
  unavailable: 'The result could not be confirmed. Reload the page to see the current setting before trying again.',
};

type AccessResult = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type AdminDependencies = { getAccess: () => Promise<AccessResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
/** Identity operators only. Needs a fresh second step and a reference; the API audits it. */
export async function handleAdminStaffImport(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: AdminDependencies): Promise<Response> {
  if (request.method !== 'POST') return refuse('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return refuse('Origin rejected', 403);
  if (!adminUuid(sourceId)) return refuse('Organization unavailable', 404);
  const id = sourceId.toLowerCase(), page = `/admin/organizations/${id}/staff-import`;
  let access: AccessResult;
  try { access = await dependencies.getAccess(); } catch { return refuse('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return refuse('Operator access required', 403);
  if (access.state !== 'ready') return refuse('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return refuse('Identity operator access required', 403);
  const form = await boundedForm(request), status = form?.get('status');
  const fields = ['status', 'expectedVersion', 'reference', ...(status === 'on' ? ['domains'] : [])];
  if (!form || (status !== 'on' && status !== 'off') || fields.some(key => form.getAll(key).length !== 1) ||
      [...form.keys()].some(key => !fields.includes(key)) || !version(form.get('expectedVersion'))) return refuse('Invalid staff import change', 400);
  const done = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  const change = form.get('reference')!.trim();
  if (!reference(change)) return done('invalid_staff_import_change');
  const domains = (form.get('domains') ?? '').split(/[\s,]+/).filter(Boolean);
  try {
    const response = await dependencies.api(`/v1/admin/organizations/${id}/staff-import`, { method: 'POST',
      body: { status, expectedVersion: form.get('expectedVersion')!, reference: change, ...(status === 'on' ? { domains } : {}) } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return done('operator_step_up_required');
    if (response.ok) return done(parseAdminStaffImport(value, id)?.status === status ? status : 'unavailable');
    if (record(value) && typeof value.error === 'string' && Object.hasOwn(adminStaffImportNotices, value.error)) return done(value.error);
    if (response.status === 403) return refuse('Identity operator access required', 403);
  } catch { /* A lost answer does not say whether the change was made. */ }
  return done('unavailable');
}
