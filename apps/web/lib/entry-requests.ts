import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { safeApplicationLaunchUrl } from './application-launch';
import { appClientId } from './application-support';
import { actionNotSavedRedirect } from './auth-return';

/** ENT-001: a person whom a restricted app did not let in asks the people who run it. */
export const entryRequestContract = 'accesslobby.entry-request.v0.1';
export const entryRequestsContract = 'accesslobby.entry-requests.v0.1';
export const myEntryRequestsContract = 'accesslobby.my-entry-requests.v0.1';
export type WaitingEntryRequest = { clientId: string; name: string; requestedAt: string };
export type EntryRequest = { application: { clientId: string; name: string }; personId: string } & (
  { state: 'can_ask' | 'closed' } | { state: 'waiting'; name: string; requestedAt: string } |
  { state: 'declined'; askAgainAt: string } | { state: 'open'; launchUrl: string | null });
export type EntryRequests = { waiting: { personId: string; name: string; requestedAt: string }[]; names: Map<string, string>; truncated: boolean };

export const entryRequestPage = (clientId: string) => `/apps/enter/${clientId}`;
/** Both sides see this code, so a manager can tell that a typed name belongs to the person in front of them. */
export const personCheckCode = (personId: string) => `${personId.slice(0, 4)}-${personId.slice(4, 8)}`.toUpperCase();

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const label = (value: unknown, max: number): value is string => typeof value === 'string' && [...value].length >= 2 && [...value].length <= max && !/[\x00-\x1f\x7f]/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const httpsUrl = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === 'localhost'; } catch { return false; }
};

export function parseEntryRequest(value: unknown, clientId: string): EntryRequest | null {
  if (!record(value) || value.contract !== entryRequestContract || !record(value.application) || value.application.clientId !== clientId ||
      !label(value.application.name, 120) || !adminUuid(value.personId)) return null;
  const base = { application: { clientId, name: value.application.name }, personId: value.personId };
  switch (value.state) {
    case 'can_ask': case 'closed': return { ...base, state: value.state };
    case 'waiting': return label(value.name, 80) && date(value.requestedAt) ? { ...base, state: 'waiting', name: value.name, requestedAt: value.requestedAt } : null;
    case 'declined': return date(value.askAgainAt) ? { ...base, state: 'declined', askAgainAt: value.askAgainAt } : null;
    case 'open': return value.launchUrl === null || httpsUrl(value.launchUrl) ? { ...base, state: 'open', launchUrl: value.launchUrl } : null;
    default: return null;
  }
}

/** Every app this person still waits for, so a question can be found and taken back without its link. */
export function parseWaitingEntryRequests(value: unknown): WaitingEntryRequest[] | null {
  if (!record(value) || value.contract !== myEntryRequestsContract || !Array.isArray(value.waiting) || value.waiting.length > 20) return null;
  const waiting: WaitingEntryRequest[] = [];
  for (const row of value.waiting) {
    if (!record(row) || typeof row.clientId !== 'string' || !appClientId(row.clientId) || !label(row.name, 120) || !date(row.requestedAt)) return null;
    waiting.push({ clientId: row.clientId, name: row.name, requestedAt: row.requestedAt });
  }
  return waiting;
}

/** ACC-002: back to the app a switch started from. A hidden app counts too, because the person came from it.
 * Whoever may not enter reads why, and what they can do, instead of an app list without that app. */
export function returnToApplication(data: EntryRequest): string {
  return data.state === 'open' ? safeApplicationLaunchUrl(data.launchUrl) ?? '/apps' : entryRequestPage(data.application.clientId);
}

export function parseEntryRequests(value: unknown, applicationId: string): EntryRequests | null {
  if (!record(value) || value.contract !== entryRequestsContract || value.applicationId !== applicationId.toLowerCase() || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.waiting) || value.waiting.length > 100 || !Array.isArray(value.letIn) || value.letIn.length > 1000) return null;
  const waiting: EntryRequests['waiting'] = [], names = new Map<string, string>();
  for (const row of value.waiting) {
    if (!record(row) || !adminUuid(row.personId) || !label(row.name, 80) || !date(row.requestedAt)) return null;
    waiting.push({ personId: row.personId, name: row.name, requestedAt: row.requestedAt });
  }
  for (const row of value.letIn) {
    if (!record(row) || !adminUuid(row.personId) || !label(row.name, 80)) return null;
    names.set(row.personId, row.name);
  }
  return { waiting, names, truncated: value.truncated };
}

export const entryRequestNotices: Record<string, { good: boolean; text: string }> = {
  asked: { good: true, text: 'Your question is saved.' },
  withdrawn: { good: true, text: 'You took your question back. The people who run this app no longer see it.' },
  entry_request_not_waiting: { good: false, text: 'This question was no longer waiting, so there was nothing to take back. See below what is true now.' },
  invalid_entry_request: { good: false, text: 'Use a name of 2 to 80 characters, without a link, an email address or a phone number.' },
  entry_already_open: { good: true, text: 'You already have access.' },
  entry_request_declined: { good: false, text: 'The people who run this app said no for now.' },
  application_signup_closed: { good: false, text: 'This app is not taking new people right now.' },
  too_many_entry_requests: { good: false, text: 'You are waiting for 20 apps already. Take back a question you no longer need under “My app access”, then ask again.' },
  unavailable: { good: false, text: 'The result could not be confirmed. Check below before you ask again.' },
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body?: object }) => Promise<Response> };
const code = async (response: Response) => { const body: unknown = await response.json().catch(() => null); return record(body) && typeof body.error === 'string' ? body.error : ''; };

async function guarded(request: Request, origin: string, page: string, dependencies: Dependencies): Promise<Response | null> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  return signedIn ? null : actionNotSavedRedirect(page, origin);
}

export async function handleEntryRequest(request: Request, origin: string, clientId: string, dependencies: Dependencies) {
  if (!appClientId(clientId)) return error('Application unavailable', 404);
  const page = entryRequestPage(clientId), stopped = await guarded(request, origin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  if (!form || [...form.keys()].join() !== 'name') return error('Invalid request', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, origin).href } });
  try {
    const response = await dependencies.api(`/v1/entry-requests/${clientId}`, { method: 'POST', body: { name: form.get('name')!.trim() } });
    if (response.status === 401) return actionNotSavedRedirect(page, origin);
    if (response.ok) return back(parseEntryRequest(await response.json(), clientId)?.state === 'waiting' ? 'asked' : 'unavailable');
    const reason = await code(response);
    if (Object.hasOwn(entryRequestNotices, reason)) return back(reason);
    if (response.status === 403) return error('Current account access required', 403);
    if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the question was saved. */ }
  return back('unavailable');
}

/** The person takes their own question back. */
export async function handleEntryRequestWithdrawal(request: Request, origin: string, clientId: string, dependencies: Dependencies) {
  if (!appClientId(clientId)) return error('Application unavailable', 404);
  const page = entryRequestPage(clientId), stopped = await guarded(request, origin, page, dependencies);
  if (stopped) return stopped;
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, origin).href } });
  try {
    const response = await dependencies.api(`/v1/entry-requests/${clientId}/withdraw`, { method: 'POST' });
    if (response.status === 401) return actionNotSavedRedirect(page, origin);
    if (response.ok) { const now = parseEntryRequest(await response.json(), clientId); return back(now && now.state !== 'waiting' ? 'withdrawn' : 'unavailable'); }
    const reason = await code(response);
    if (reason === 'entry_request_not_waiting') return back(reason);
    if (response.status === 403) return error('Current account access required', 403);
    if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the question is gone. */ }
  return back('unavailable');
}

/** A manager's "not now". Their "yes" is the ordinary entry grant. */
export async function handleEntryRequestDecline(request: Request, origin: string, applicationId: string, dependencies: Dependencies) {
  if (!adminUuid(applicationId)) return error('Application unavailable', 404);
  const id = applicationId.toLowerCase(), page = `/apps/manage/${id}/grants`, stopped = await guarded(request, origin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request), personId = form?.get('personId');
  if (!form || [...form.keys()].join() !== 'personId' || !adminUuid(personId)) return error('Invalid request', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, origin).href } });
  try {
    const response = await dependencies.api(`/v1/applications/${id}/entry-requests/${personId.toLowerCase()}/decline`, { method: 'POST' });
    if (response.status === 401) return actionNotSavedRedirect(page, origin);
    if (response.ok) { const body: unknown = await response.json(); return back(record(body) && body.declined === true ? 'declined' : 'identity_unavailable'); }
    const reason = await code(response);
    if (reason === 'entry_request_not_found') return back(reason);
    if (response.status === 403) return error('Current account access required', 403);
    if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the answer was saved. */ }
  return back('identity_unavailable');
}
