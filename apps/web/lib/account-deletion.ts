import { actionFailurePage } from './action-failure';
import type { CurrentIdentityResult } from './current-identity-model';
import { accountLoginHref } from './auth-return';

/** DAT-001: the person's AccessLobby account deletion request. */
export const accountDeletionContract = 'accesslobby.account-deletion.v0.1';
export const accountDeletionPath = '/v1/account/deletion-request';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
export const deletionRequestId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const statuses = ['requested', 'cancelled', 'completed', 'declined'] as const;

export type DeletionRequest = { id: string; status: typeof statuses[number]; requestedAt: string; dueAt: string; closedAt: string | null };
export type AccountDeletion = { dueDays: number; request: DeletionRequest | null };

export function parseDeletionRequest(value: unknown): DeletionRequest | null {
  if (!record(value) || !deletionRequestId(value.id) || !statuses.includes(value.status as never) || !date(value.requestedAt) ||
      !date(value.dueAt) || !(value.closedAt === null || date(value.closedAt)) || (value.status === 'requested') !== (value.closedAt === null)) return null;
  return { id: value.id, status: value.status as DeletionRequest['status'], requestedAt: value.requestedAt, dueAt: value.dueAt, closedAt: value.closedAt as string | null };
}

export function parseAccountDeletion(value: unknown): AccountDeletion | null {
  if (!record(value) || value.contract !== accountDeletionContract || typeof value.dueDays !== 'number' ||
      !Number.isSafeInteger(value.dueDays) || value.dueDays < 1 || value.dueDays > 90) return null;
  if (value.request === null) return { dueDays: value.dueDays, request: null };
  const request = parseDeletionRequest(value.request);
  return request ? { dueDays: value.dueDays, request } : null;
}

export const accountDeletionNotices: Record<string, string> = {
  deletion_requested: 'Deletion requested. An operator will complete it, and you will lose access to your AccessLobby account when they do.',
  deletion_unchanged: 'Your deletion request was already recorded.',
  deletion_cancelled: 'Your deletion request was cancelled. Your account stays as it is.',
  deletion_request_closed: 'That request was already completed or declined. Check its status below.',
  deletion_request_not_found: 'That request was not found. Check its status below.',
  invalid_deletion_request: 'Tick the box to confirm before sending the request.',
  deletion_unavailable: 'We could not confirm the result. Check the status below before trying again.',
};

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, noStore);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...noStore, location: new URL(path, origin).href } });
const page = '/identity';
const back = (notice: string, origin: string) => redirect(`${page}?notice=${encodeURIComponent(notice)}#your-data`, origin);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };

async function form(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > 1024) { await reader.cancel(); return null; } chunks.push(part.value); }
    const all = new Uint8Array(size); let index = 0;
    for (const chunk of chunks) { all.set(chunk, index); index += chunk.length; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(all));
  } catch { return null; } finally { reader.releaseLock(); }
}

/** POST /identity/deletion/action: request (with a ticked confirmation) or cancel a deletion request. */
export async function handleAccountDeletionAction(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref(page), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const body = await form(request);
  const intent = body?.get('intent');
  const keys = intent === 'request-deletion' ? ['intent', 'confirmDeletion'] : intent === 'cancel-deletion' ? ['intent', 'requestId'] : null;
  if (!body || !keys || keys.some(key => body.getAll(key).length !== 1) || Array.from(body.keys()).some(key => !keys.includes(key))) {
    return intent === 'request-deletion' && body && !body.has('confirmDeletion') ? back('invalid_deletion_request', origin) : error('Invalid deletion request', 400);
  }
  if (intent === 'request-deletion' && body.get('confirmDeletion') !== 'yes') return back('invalid_deletion_request', origin);
  if (intent === 'cancel-deletion' && !deletionRequestId(body.get('requestId'))) return error('Invalid deletion request', 400);
  let notice = 'deletion_unavailable';
  try {
    const response = intent === 'request-deletion'
      ? await dependencies.api(accountDeletionPath, { method: 'POST', body: { confirm: true } })
      : await dependencies.api(`${accountDeletionPath}/cancel`, { method: 'POST', body: { requestId: body.get('requestId') } });
    if (response.status === 401) return redirect(accountLoginHref(page), origin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.status === 200 && record(value) && value.contract === accountDeletionContract && typeof value.changed === 'boolean') {
      const result = parseDeletionRequest(value.request);
      if (intent === 'request-deletion' && result?.status === 'requested') notice = value.changed ? 'deletion_requested' : 'deletion_unchanged';
      if (intent === 'cancel-deletion' && result?.status === 'cancelled' && result.id === body.get('requestId')) notice = 'deletion_cancelled';
    } else if (record(value) && ((value.error === 'deletion_request_closed' && response.status === 409) ||
        (value.error === 'deletion_request_not_found' && response.status === 404))) notice = value.error as string;
  } catch { /* An uncertain reply does not establish that the action failed. */ }
  return back(notice, origin);
}
