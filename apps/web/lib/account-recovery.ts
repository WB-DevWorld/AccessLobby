import { actionFailurePage } from './action-failure';
import { accountLoginHref } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';

/** REC-001: a saved recovery key, and the request it can open when the account's email is lost. */
export const accountRecoveryContract = 'accesslobby.account-recovery.v0.1';
export const publicRecoveryContract = 'accesslobby.public-account-recovery.v0.1';
export const accountRecoveryPath = '/v1/account/recovery';
export const recoveryKeyPage = '/security/recovery-key';
export const recoveryRequestPage = '/recovery/request';
/** How long a new key, or the answer to a request, can be read again in the same browser. */
export const recoveryViewSeconds = 600;
export const recoveryCookie = (secure: boolean) => secure ? '__Host-al-recovery' : 'al-recovery';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const dateOrNull = (value: unknown): value is string | null => value === null || date(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 90;
export const recoveryRequestId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const keyText = (value: unknown): value is string => typeof value === 'string' && /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/.test(value);

const openStatuses = ['requested', 'waiting', 'approved'] as const;
const statuses = [...openStatuses, 'completed', 'cancelled', 'declined', 'expired'] as const;
export type RecoveryStatus = typeof statuses[number];
export type RecoveryRequest = { id: string; status: RecoveryStatus; requestedAt: string; expiresAt: string; waitEndsAt: string | null; closedAt: string | null };
export type RecoveryPolicy = { approvals: number; waitDays: number };
export type AccountRecovery = { policy: RecoveryPolicy; recentSignIn: boolean; key: { createdAt: string } | null; request: RecoveryRequest | null };
export type RecoveryAnswer = { policy: RecoveryPolicy; request: RecoveryRequest };
export const recoveryIsOpen = (request: RecoveryRequest | null) => !!request && openStatuses.includes(request.status as never);

export function parseRecoveryPolicy(value: unknown): RecoveryPolicy | null {
  return record(value) && count(value.approvals) && count(value.waitDays) ? { approvals: value.approvals, waitDays: value.waitDays } : null;
}
export function parseRecoveryRequest(value: unknown): RecoveryRequest | null {
  if (!record(value) || !recoveryRequestId(value.id) || !statuses.includes(value.status as never) || !date(value.requestedAt) || !date(value.expiresAt) ||
      !dateOrNull(value.waitEndsAt) || !dateOrNull(value.closedAt) || openStatuses.includes(value.status as never) !== (value.closedAt === null) ||
      ((value.status === 'waiting' || value.status === 'approved') && value.waitEndsAt === null)) return null;
  return { id: value.id, status: value.status as RecoveryStatus, requestedAt: value.requestedAt, expiresAt: value.expiresAt, waitEndsAt: value.waitEndsAt, closedAt: value.closedAt };
}
export function parseAccountRecovery(value: unknown): AccountRecovery | null {
  if (!record(value) || value.contract !== accountRecoveryContract || typeof value.recentSignIn !== 'boolean') return null;
  const policy = parseRecoveryPolicy(value.policy), request = value.request === null ? null : parseRecoveryRequest(value.request);
  const key = record(value.key) && date(value.key.createdAt) ? { createdAt: value.key.createdAt } : null;
  if (!policy || (value.request !== null && !request) || (value.key !== null && !key)) return null;
  return { policy, recentSignIn: value.recentSignIn, key, request };
}
export function parseRecoveryAnswer(value: unknown): RecoveryAnswer | null {
  if (!record(value) || value.contract !== publicRecoveryContract) return null;
  const policy = parseRecoveryPolicy(value.policy), request = parseRecoveryRequest(value.request);
  return policy && request ? { policy, request } : null;
}

/** What the sealed, HttpOnly cookie may hold. Neither ever enters a web address or a log. */
export type RecoveryView = { kind: 'key'; personId: string; recoveryKey: string } | ({ kind: 'request' } & RecoveryAnswer);
export function parseRecoveryView(value: unknown): RecoveryView | null {
  if (!record(value)) return null;
  if (value.kind === 'key') return recoveryRequestId(value.personId) && keyText(value.recoveryKey) ? { kind: 'key', personId: value.personId, recoveryKey: value.recoveryKey } : null;
  const answer = value.kind === 'request' ? parseRecoveryAnswer({ ...value, contract: publicRecoveryContract }) : null;
  return answer && { kind: 'request', ...answer };
}

type Notice = { text: string; role: 'status' | 'alert' };
export const recoveryKeyNotices: Record<string, Notice> = {
  key_created: { text: 'New recovery key ready. Save it now: it is shown only here, for the next few minutes.', role: 'status' },
  key_saved: { text: 'Your recovery key is active. Keep it somewhere safe.', role: 'status' },
  key_removed: { text: 'Recovery key removed. It no longer works.', role: 'status' },
  request_cancelled: { text: 'Recovery stopped. Your account is unchanged and the key that was used no longer works. Change your password now, then create a new key.', role: 'status' },
  recent_sign_in_required: { text: 'Sign in again first. Nothing was changed.', role: 'alert' },
  recovery_request_open: { text: 'Someone has asked to recover this account. Stop that request before changing your key.', role: 'alert' },
  recovery_request_closed: { text: 'That request had already ended. Check its result below.', role: 'alert' },
  recovery_request_not_found: { text: 'That request was not found. Check the current state below.', role: 'alert' },
  confirm_required: { text: 'Tick the box to confirm. Nothing was changed.', role: 'alert' },
  unavailable: { text: 'We could not confirm the result. Check the state below before trying again.', role: 'alert' },
};
export const recoveryRequestNotices: Record<string, Notice> = {
  recovery_key_not_accepted: { text: 'That recovery key was not accepted. Check each group of four, and use your newest key: creating a new one ends the old one.', role: 'alert' },
  invalid_recovery_email: { text: 'Enter a complete email address that you can open, such as name@example.com.', role: 'alert' },
  recovery_email_differs: { text: 'A request is already open with a different new email address. Use that same address, or wait for the request to end.', role: 'alert' },
  recovery_request_limit: { text: 'This account has had too many recovery requests in the last 30 days. Try again later.', role: 'alert' },
  recovery_not_available: { text: 'This account cannot be recovered here. It may be restricted, or belong to an AccessLobby operator.', role: 'alert' },
  recovery_request_not_found: { text: 'That key is correct, but it has not been used to ask for recovery yet.', role: 'alert' },
  busy: { text: 'Too many attempts right now. Wait a few minutes and try again.', role: 'alert' },
  unavailable: { text: 'We could not confirm the result. Check your request below with the same key before sending it again.', role: 'alert' },
};

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, noStore);

export async function recoveryForm(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > 2048) { await reader.cancel(); return null; } chunks.push(part.value); }
    const all = new Uint8Array(size); let index = 0;
    for (const chunk of chunks) { all.set(chunk, index); index += chunk.length; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(all));
  } catch { return null; } finally { reader.releaseLock(); }
}
const exactly = (form: URLSearchParams, keys: readonly string[]) =>
  keys.every(key => form.getAll(key).length === 1) && Array.from(form.keys()).every(key => keys.includes(key));

type Common = { seal: (value: Record<string, unknown>, seconds: number) => Promise<string>; secure: boolean };
function redirect(path: string, origin: string, cookie?: { value: string; secure: boolean; seconds: number }) {
  const headers = new Headers({ ...noStore, location: new URL(path, origin).href });
  if (cookie) headers.append('set-cookie', `${recoveryCookie(cookie.secure)}=${cookie.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${cookie.seconds}${cookie.secure ? '; Secure' : ''}`);
  return new Response(null, { status: 303, headers });
}

const keyIntents: Record<string, readonly string[]> = { 'create-key': ['intent'], 'key-saved': ['intent'],
  'remove-key': ['intent', 'confirm'], 'cancel-request': ['intent', 'requestId'] };

/** POST /security/recovery-key/action, for the signed-in person. */
export async function handleRecoveryKeyAction(request: Request, origin: string, dependencies: Common & {
  getIdentity: () => Promise<CurrentIdentityResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref(recoveryKeyPage), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await recoveryForm(request), intent = form?.get('intent') ?? '';
  if (!form || !Object.hasOwn(keyIntents, intent)) return error('Invalid recovery key request', 400);
  const back = (notice: string, view?: string) => redirect(`${recoveryKeyPage}?notice=${notice}`, origin,
    view === undefined ? undefined : { value: view, secure: dependencies.secure, seconds: view ? recoveryViewSeconds : 0 });
  if (intent === 'remove-key' && !form.has('confirm')) return back('confirm_required');
  if (!exactly(form, keyIntents[intent]!) || (intent === 'remove-key' && form.get('confirm') !== 'yes') ||
      (intent === 'cancel-request' && !recoveryRequestId(form.get('requestId')))) return error('Invalid recovery key request', 400);
  if (intent === 'key-saved') return back('key_saved', '');
  try {
    const response = intent === 'create-key' ? await dependencies.api(`${accountRecoveryPath}/key`, { method: 'POST', body: {} })
      : intent === 'remove-key' ? await dependencies.api(`${accountRecoveryPath}/key/remove`, { method: 'POST', body: {} })
        : await dependencies.api(`${accountRecoveryPath}/cancel`, { method: 'POST', body: { requestId: form.get('requestId') } });
    if (response.status === 401) return redirect(accountLoginHref(recoveryKeyPage), origin);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const state = parseAccountRecovery(value);
      if (intent === 'create-key' && state?.key && record(value) && keyText(value.recoveryKey)) {
        return back('key_created', await dependencies.seal({ kind: 'key', personId: identity.person.id, recoveryKey: value.recoveryKey }, recoveryViewSeconds));
      }
      if (intent === 'remove-key' && state && !state.key) return back('key_removed', '');
      if (intent === 'cancel-request' && state?.request?.id === form.get('requestId') && state?.request?.status === 'cancelled') return back('request_cancelled', '');
      return back('unavailable');
    }
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (Object.hasOwn(recoveryKeyNotices, code)) return back(code);
    if (response.status === 403) return error('Account unavailable', 403);
  } catch { /* An uncertain reply does not establish that the action failed. */ }
  return back('unavailable');
}

/** POST /recovery/request/action, signed out. The key travels only in the form body and is never sent back. */
export async function handleRecoveryRequestAction(request: Request, origin: string, dependencies: Common & {
  api: (path: string, body: object) => Promise<Response> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  const form = await recoveryForm(request), intent = form?.get('intent');
  if (!form || (intent !== 'request' && intent !== 'status' && intent !== 'done') ||
      !exactly(form, intent === 'request' ? ['intent', 'recoveryKey', 'newEmail'] : intent === 'status' ? ['intent', 'recoveryKey'] : ['intent'])) return error('Invalid recovery request', 400);
  const back = (notice: string | null, view?: string) => redirect(`${recoveryRequestPage}${notice ? `?notice=${notice}` : ''}`, origin,
    view === undefined ? undefined : { value: view, secure: dependencies.secure, seconds: view ? recoveryViewSeconds : 0 });
  if (intent === 'done') return back(null, '');
  const recoveryKey = form.get('recoveryKey')!.trim();
  try {
    const response = intent === 'request'
      ? await dependencies.api('/v1/public/account-recovery', { recoveryKey, newEmail: form.get('newEmail')!.trim() })
      : await dependencies.api('/v1/public/account-recovery/status', { recoveryKey });
    if (response.status === 429) return back('busy');
    const value: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const answer = parseRecoveryAnswer(value);
      return answer ? back(null, await dependencies.seal({ kind: 'request', ...answer }, recoveryViewSeconds)) : back('unavailable');
    }
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (Object.hasOwn(recoveryRequestNotices, code)) return back(code);
  } catch { /* An uncertain reply does not establish that the request failed. */ }
  return back('unavailable');
}
