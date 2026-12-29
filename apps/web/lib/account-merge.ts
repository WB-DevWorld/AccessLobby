import { actionFailurePage } from './action-failure';
import { accountLoginHref } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';

/** MRG-001: joining two accounts of the same person. The API holds the policy; this only asks, explains and passes on. */
export const accountMergeContract = 'accesslobby.account-merge.v0.1';
export const accountMergePath = '/v1/account/merge';
export const accountMergePage = '/accounts/merge';
export const closedAccountPage = '/accounts/merge/closed';
/** One sitting, as in the API. The code never enters an address: it waits in a sealed, HttpOnly cookie. */
export const mergeCookieSeconds = 1800;
export const mergeCookie = (secure: boolean) => secure ? '__Host-al-merge' : 'al-merge';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const dateOrNull = (value: unknown): value is string | null => value === null || date(value);
const text = (value: unknown, max = 254): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const days = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 365;
const client = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value);
const code = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const roles = ['owner', 'administrator', 'member'] as const;
export type MergeRole = typeof roles[number];
const role = (value: unknown): value is MergeRole => roles.includes(value as MergeRole);
const higherRoles = [null, 'moves', 'agreed', 'needs_owner'] as const;
export type HigherRole = typeof higherRoles[number];
export const higherRole = (value: unknown): value is HigherRole => higherRoles.includes(value as HigherRole);
export const mergeRole = role;

export type MergeOverview = {
  apps: { clientId: string; name: string | null; lastUsedAt: string }[];
  organizations: { id: string; name: string; role: MergeRole; keptRole: MergeRole | null; higherRole: HigherRole }[];
  ownedApps: { id: string; name: string }[]; runningServices: { id: string; name: string }[];
};
const statuses = ['proving', 'joined', 'waiting', 'merged', 'finished', 'stopped', 'undone'] as const;
const reasons = ['account_stopped', 'owner_stopped', 'proof_expired', 'replaced', 'warning_failed', 'account_changed', 'not_allowed', 'restored'] as const;
export type MergeStopReason = typeof reasons[number];
type Common = { id: string; closing: 'this' | 'other' | null; otherEmail: string | null; proofEndsAt: string; waitEndsAt: string | null; undoUntil: string | null; endedAt: string | null; endReason: MergeStopReason | null };
export type AccountMerge = Common & ({ status: 'proving' | 'merged' | 'finished' | 'stopped' | 'undone' } | { status: 'joined'; closeThis: MergeOverview; closeOther: MergeOverview } | { status: 'waiting'; moving: MergeOverview });
export type MergePolicy = { objectDays: number; undoDays: number; sittingMinutes: number };
export type AccountMergeState = { available: boolean; recentSignIn: boolean; policy: MergePolicy; merge: AccountMerge | null };

function items<T>(value: unknown, read: (item: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(value) || value.length > 2000) return null;
  const found = value.map(item => record(item) ? read(item) : null);
  return found.includes(null) ? null : found as T[];
}
const named = (item: Record<string, unknown>) => uuid(item.id) && text(item.name) ? { id: item.id, name: item.name } : null;
function parseOverview(value: unknown): MergeOverview | null {
  if (!record(value)) return null;
  const apps = items(value.apps, item => client(item.clientId) && (item.name === null || text(item.name)) && date(item.lastUsedAt) ? { clientId: item.clientId, name: item.name, lastUsedAt: item.lastUsedAt } : null);
  const organizations = items(value.organizations, item => uuid(item.id) && text(item.name) && role(item.role) && (item.keptRole === null || role(item.keptRole)) && higherRole(item.higherRole)
    ? { id: item.id, name: item.name, role: item.role, keptRole: item.keptRole, higherRole: item.higherRole } : null);
  const ownedApps = items(value.ownedApps, named), runningServices = items(value.runningServices, named);
  return apps && organizations && ownedApps && runningServices ? { apps, organizations, ownedApps, runningServices } : null;
}
function parseMerge(value: unknown): AccountMerge | null {
  if (!record(value) || !uuid(value.id) || !statuses.includes(value.status as never) || !(value.closing === null || value.closing === 'this' || value.closing === 'other') ||
      !(value.otherEmail === null || text(value.otherEmail)) || !date(value.proofEndsAt) || !dateOrNull(value.waitEndsAt) || !dateOrNull(value.undoUntil) || !dateOrNull(value.endedAt) ||
      !(value.endReason === null || reasons.includes(value.endReason as never))) return null;
  const common: Common = { id: value.id, closing: value.closing, otherEmail: value.otherEmail, proofEndsAt: value.proofEndsAt, waitEndsAt: value.waitEndsAt, undoUntil: value.undoUntil,
    endedAt: value.endedAt, endReason: value.endReason as MergeStopReason | null };
  const status = value.status as AccountMerge['status'];
  if (status === 'joined') {
    const closeThis = parseOverview(value.closeThis), closeOther = parseOverview(value.closeOther);
    return closeThis && closeOther ? { ...common, status, closeThis, closeOther } : null;
  }
  if (status === 'proving') return { ...common, status };
  if (status === 'stopped') return common.endReason ? { ...common, status } : null;
  if (!common.closing || !common.waitEndsAt) return null;
  if (status === 'waiting') { const moving = parseOverview(value.moving); return moving && { ...common, status, moving }; }
  return common.undoUntil ? { ...common, status } : null;
}
export function parseAccountMerge(value: unknown): AccountMergeState | null {
  if (!record(value) || value.contract !== accountMergeContract || typeof value.available !== 'boolean' || typeof value.recentSignIn !== 'boolean' || !record(value.policy) ||
      !days(value.policy.objectDays) || !days(value.policy.undoDays) || !days(value.policy.sittingMinutes)) return null;
  const merge = value.merge === null ? null : parseMerge(value.merge);
  if (value.merge !== null && !merge) return null;
  return { available: value.available, recentSignIn: value.recentSignIn, merge,
    policy: { objectDays: value.policy.objectDays, undoDays: value.policy.undoDays, sittingMinutes: value.policy.sittingMinutes } };
}

/** What the sealed cookie may hold: the code between the two sign-ins, or the closed account's own token for its one page. */
export type MergeView = { kind: 'code'; personId: string; code: string }
  | { kind: 'closed'; accessToken: string; mergeId: string; mergedAt: string; undoUntil: string; otherEmail: string | null };
export function parseMergeView(value: unknown): MergeView | null {
  if (!record(value)) return null;
  if (value.kind === 'code') return uuid(value.personId) && code(value.code) ? { kind: 'code', personId: value.personId, code: value.code } : null;
  if (value.kind !== 'closed' || typeof value.accessToken !== 'string' || !value.accessToken) return null;
  const merge = parseClosedMerge({ contract: accountMergeContract, merge: { id: value.mergeId, mergedAt: value.mergedAt, undoUntil: value.undoUntil, otherEmail: value.otherEmail } });
  return merge && { kind: 'closed', accessToken: value.accessToken, ...merge };
}
export function parseClosedMerge(value: unknown): { mergeId: string; mergedAt: string; undoUntil: string; otherEmail: string | null } | null {
  if (!record(value) || value.contract !== accountMergeContract || !record(value.merge)) return null;
  const { id, mergedAt, undoUntil, otherEmail } = value.merge;
  return uuid(id) && date(mergedAt) && date(undoUntil) && (otherEmail === null || text(otherEmail)) ? { mergeId: id, mergedAt, undoUntil, otherEmail } : null;
}

type Notice = { text: string; role: 'status' | 'alert' };
const nothing = 'Nothing was changed.';
export const accountMergeNotices: Record<string, Notice> = {
  joined: { text: 'Both accounts are confirmed as yours. Now choose which one stays.', role: 'status' },
  confirmed: { text: 'Your choice is saved. Nothing moves yet.', role: 'status' },
  stopped: { text: 'Stopped. Both accounts stay as they are.', role: 'status' },
  undone: { text: 'Undone. Both accounts can be used again. Sign in again to the account that was closed.', role: 'status' },
  undone_partly: { text: 'Undone. Some things did not go back because they changed after the accounts were joined. Check your organizations and apps.', role: 'status' },
  account_merge_not_available: { text: `Joining accounts is not open right now. ${nothing}`, role: 'alert' },
  recent_sign_in_required: { text: `Sign in again first. ${nothing}`, role: 'alert' },
  company_sign_in: { text: 'This account is connected to a company’s own sign-in, so it cannot be joined with another. You can disconnect the company on your Security page.', role: 'alert' },
  company_sign_in_unknown: { text: `We could not check whether a company manages this account. ${nothing} Try again in a moment.`, role: 'alert' },
  verified_email_required: { text: 'Confirm the email address of this account first. We must be able to warn you there.', role: 'alert' },
  operator_account: { text: 'The account of an AccessLobby operator cannot be joined with another.', role: 'alert' },
  account_suspended: { text: 'One of these accounts is restricted, so they cannot be joined.', role: 'alert' },
  recovery_open: { text: 'One of these accounts has an open recovery request. Finish or stop it first.', role: 'alert' },
  deletion_open: { text: 'One of these accounts has an open request to be deleted. Cancel it first, or let it finish.', role: 'alert' },
  staff_import: { text: 'A company manages one of these accounts through its staff list. That company must remove it from the list first.', role: 'alert' },
  owner_request_open: { text: 'One of these accounts is part of a request about who owns an organization. Wait until that has ended.', role: 'alert' },
  account_merge_open: { text: 'This account is already being joined, or was joined less than 30 days ago.', role: 'alert' },
  account_merge_proof_expired: { text: `The time to sign in to both accounts ran out. ${nothing} Start again.`, role: 'alert' },
  same_account: { text: 'You signed in to the same account again. Sign in to the other one.', role: 'alert' },
  service_running: { text: 'The account you want to close runs a service or AI agent in your own name. Stop it first, or keep this account.', role: 'alert' },
  organization_suspended: { text: 'The account you want to close belongs to a suspended organization, whose owners cannot answer now. Leave that organization first, wait until the suspension is lifted, or keep this account.', role: 'alert' },
  apps_not_accepted: { text: `Tick every app before you confirm. ${nothing}`, role: 'alert' },
  account_merge_closed: { text: 'This has already ended. See the result below.', role: 'alert' },
  account_merge_changed: { text: 'This can no longer be undone here, because the closed account was changed since. Get help below.', role: 'alert' },
  account_merge_not_found: { text: 'That was not found. See the current state below.', role: 'alert' },
  unavailable: { text: 'We could not confirm the result. Check the state below before you try again.', role: 'alert' },
};
export const stopReasons: Record<MergeStopReason, string> = {
  account_stopped: 'It was stopped from one of the two accounts.', owner_stopped: 'An owner of one of the organizations stopped it.', proof_expired: 'The time to finish ran out.',
  replaced: 'It was started again.', warning_failed: 'We could not send the warning email to both accounts.',
  account_changed: 'The account that would close was used in a new app, or joined a new organization, after you confirmed.',
  not_allowed: 'One of the accounts can no longer be joined, for example because it or one of its organizations was restricted.', restored: 'AccessLobby was restored from a backup, so it was stopped to be safe.',
};

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (reason: string, status: number) => actionFailurePage(reason, status, noStore);
function redirect(path: string, origin: string, cookie?: { value: string; secure: boolean; seconds: number }) {
  const headers = new Headers({ ...noStore, location: new URL(path, origin).href });
  if (cookie) headers.append('set-cookie', `${mergeCookie(cookie.secure)}=${cookie.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${cookie.seconds}${cookie.secure ? '; Secure' : ''}`);
  return new Response(null, { status: 303, headers });
}
/** Room for every app a person may have used. */
const formBytes = 128 * 1024;
async function formOf(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), parts: Uint8Array[] = []; let size = 0;
  for (;;) {
    const part = await reader.read().catch(() => null);
    if (!part) return null;
    if (part.done) break;
    size += part.value.byteLength;
    if (size > formBytes) { await reader.cancel().catch(() => {}); return null; }
    parts.push(part.value);
  }
  try { return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))); } catch { return null; }
}
const exactly = (form: URLSearchParams, keys: readonly string[], many: readonly string[] = []) =>
  keys.every(key => form.getAll(key).length === 1) && [...form.keys()].every(key => keys.includes(key) || many.includes(key));

const intents = ['start', 'join', 'confirm', 'stop', 'undo'] as const;
type Intent = typeof intents[number];
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response>;
  seal: (value: Record<string, unknown>, seconds: number) => Promise<string>; readView: () => Promise<MergeView | null>; secure: boolean;
  /** Whether a company's own system can open this account. Null when that could not be read. */
  companySignIn: () => Promise<boolean | null> };

/** POST /accounts/merge/action, for the signed-in person. */
export async function handleAccountMergeAction(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref(accountMergePage), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await formOf(request), intent = form?.get('intent') as Intent;
  if (!form || !intents.includes(intent)) return error('Invalid request', 400);
  const back = (notice: string | null, view?: string, extra = '') => redirect(`${accountMergePage}?${new URLSearchParams({ ...(notice ? { notice } : {}) })}${extra}`.replace(/\?$/, ''), origin,
    view === undefined ? undefined : { value: view, secure: dependencies.secure, seconds: view ? mergeCookieSeconds : 0 });
  const proves = intent === 'start' || intent === 'join', mergeId = form.get('mergeId'), close = form.get('close');
  if (proves ? !exactly(form, ['intent']) : !uuid(mergeId) || !exactly(form, intent === 'confirm' ? ['intent', 'mergeId', 'close'] : ['intent', 'mergeId'], intent === 'confirm' ? ['app'] : [])) return error('Invalid request', 400);
  if (intent === 'confirm' && ((close !== 'this' && close !== 'other') || !form.getAll('app').every(client))) return error('Invalid request', 400);
  let body: object = { mergeId };
  if (proves) {
    // Unknown is never sent on as "no": the account of a company must not be joined by a failed read.
    const companySignIn = await dependencies.companySignIn().catch(() => null);
    if (companySignIn === null) return back('company_sign_in_unknown');
    body = { companySignIn };
    if (intent === 'join') {
      const view = await dependencies.readView();
      if (view?.kind !== 'code') return back('account_merge_proof_expired');
      if (view.personId === identity.person.id) return back('same_account');
      body = { code: view.code, companySignIn };
    }
  } else if (intent === 'confirm') body = { mergeId, close, acceptedApps: [...new Set(form.getAll('app'))] };
  // A refused choice keeps the person on the choice they were making.
  const choice = intent === 'confirm' && (close === 'this' || close === 'other') ? `&close=${close}` : '';
  try {
    const response = await dependencies.api(`${accountMergePath}/${intent}`, { method: 'POST', body });
    if (response.status === 401) return redirect(accountLoginHref(accountMergePage), origin);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const merge = parseAccountMerge(value)?.merge;
      if (intent === 'start' && merge?.status === 'proving' && record(value) && code(value.code)) {
        return back(null, await dependencies.seal({ kind: 'code', personId: identity.person.id, code: value.code }, mergeCookieSeconds));
      }
      if (intent === 'join' && merge?.status === 'joined') return back('joined', '');
      if (intent === 'confirm' && merge?.status === 'waiting') return back('confirmed');
      if (intent === 'stop' && (merge === null || merge?.status === 'stopped')) return back('stopped', '');
      if (intent === 'undo' && merge?.status === 'undone' && record(value)) return back(value.notReturned === 0 ? 'undone' : 'undone_partly');
      return back('unavailable');
    }
    const refused = record(value) && typeof value.error === 'string' ? value.error : '';
    if (Object.hasOwn(accountMergeNotices, refused)) return back(refused, undefined, refused === 'apps_not_accepted' || refused === 'organization_suspended' || refused === 'service_running' ? choice : '');
    if (response.status === 403) return error('Account unavailable', 403);
  } catch { /* An uncertain reply does not establish that the action failed. */ }
  return back('unavailable');
}

/** POST /accounts/merge/closed/action, for an account that a merge closed. Its token is in the sealed cookie, never a session. */
export async function handleClosedAccountUndo(request: Request, origin: string, dependencies: { readView: () => Promise<MergeView | null>; secure: boolean;
  api: (accessToken: string, body: object) => Promise<Response> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  const form = await formOf(request);
  if (!form || !exactly(form, ['intent']) || form.get('intent') !== 'undo') return error('Invalid request', 400);
  const back = (notice: string, clear = false) => redirect(`${closedAccountPage}?notice=${notice}`, origin, clear ? { value: '', secure: dependencies.secure, seconds: 0 } : undefined);
  const view = await dependencies.readView();
  if (view?.kind !== 'closed') return back('expired');
  try {
    const response = await dependencies.api(view.accessToken, { mergeId: view.mergeId });
    if (response.status === 401) return back('expired', true);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value) && value.contract === accountMergeContract && value.undone === true) return back(value.notReturned === 0 ? 'undone' : 'undone_partly', true);
    const refused = record(value) && typeof value.error === 'string' ? value.error : '';
    if (refused === 'recent_sign_in_required') return back('expired', true);
    if (refused === 'account_merge_closed' || refused === 'identity_suspended' || refused === 'account_merge_changed') return back('closed', true);
  } catch { /* The page then says that the result is unknown. */ }
  return back('unavailable');
}

/** Links to this page show only where it can be used. The API and the website need the same value. */
export const accountMergeEnabled = (value = process.env.ACCOUNT_MERGE_ENABLED) => value === 'true';

/** After a refused sign-in: was this account closed by a merge that can still be undone? Anything unclear is no. */
export async function readClosedMerge(accessToken: string, apiUrl = process.env.API_INTERNAL_URL, fetcher: typeof fetch = fetch) {
  if (!apiUrl) return null;
  try {
    const response = await fetcher(`${apiUrl}${accountMergePath}/closed`, { headers: { authorization: `Bearer ${accessToken}` }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
    return response.status === 200 ? parseClosedMerge(await response.json()) : null;
  } catch { return null; }
}
/** As long as the API still calls that sign-in recent. */
export const closedCookieSeconds = 600;
