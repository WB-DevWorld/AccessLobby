import { actionFailurePage } from './action-failure';
import type { CurrentIdentityResult } from './current-identity-model';
import { accountLoginHref } from './auth-return';

/** ADR 032: the apps a person has signed in to, and Disconnect. */
export const accountConnectionsContract = 'accesslobby.account-connections.v0.1';
export const accountConnectionsPath = '/v1/account/connections';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const connectionClientId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value) &&
  value !== 'accesslobby-web';
const name = (value: unknown): value is string | null => value === null || typeof value === 'string' && value.length >= 2 &&
  value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value);

export type AppConnection = { clientId: string; applicationName: string | null; firstConnectedAt: string; lastSignedInAt: string;
  currentSessions: number; version: number };
export type AppConnections = { connections: AppConnection[]; nextCursor: string | null };
const pageSize = 25;
const cursor = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z_[a-z0-9_-]{1,80}$/.test(value);

/** The app name to search for and the page to open, or null when the link is not one of ours. */
export function accountConnectionView(q: unknown = '', after?: unknown): { q: string; after?: string } | null {
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) || (after !== undefined && !cursor(after))) return null;
  return { q: q.trim(), ...(after === undefined ? {} : { after: after as string }) };
}
const connectionQuery = (view: { q: string; after?: string }) => {
  const query = new URLSearchParams();
  if (view.q) query.set('q', view.q);
  if (view.after) query.set('after', view.after);
  return query.size ? `?${query}` : '';
};
export const accountConnectionsApiPath = (view: { q: string; after?: string }) => `${accountConnectionsPath}${connectionQuery(view)}`;
export const accountConnectionsViewPath = (view: { q: string; after?: string }) => `/apps/connected${connectionQuery(view)}`;

export function parseAccountConnections(value: unknown): AppConnections | null {
  if (!record(value) || value.contract !== accountConnectionsContract || !(value.nextCursor === null || cursor(value.nextCursor)) ||
      !Array.isArray(value.connections) || value.connections.length > pageSize) return null;
  const connections: AppConnection[] = [];
  for (const item of value.connections) {
    if (!record(item) || !connectionClientId(item.clientId) || !name(item.applicationName) || !date(item.firstConnectedAt) ||
        !date(item.lastSignedInAt) || !count(item.currentSessions) || !count(item.version) || item.version < 1) return null;
    connections.push({ clientId: item.clientId, applicationName: item.applicationName, firstConnectedAt: item.firstConnectedAt,
      lastSignedInAt: item.lastSignedInAt, currentSessions: item.currentSessions, version: item.version });
  }
  if (new Set(connections.map(item => item.clientId)).size !== connections.length) return null;
  if (value.nextCursor !== null && (connections.length !== pageSize || !value.nextCursor.endsWith(`Z_${connections.at(-1)!.clientId}`))) return null;
  return { connections, nextCursor: value.nextCursor };
}

export const accountConnectionNotices: Record<string, string> = {
  disconnected: 'App disconnected. Its sessions end when it next checks with AccessLobby. Your data in that app was not deleted.',
  unchanged: 'That app was already disconnected.',
  app_connection_changed: 'This app was active again after you opened the page. Check the list before disconnecting.',
  app_connection_not_found: 'That app is no longer connected. Check the current list.',
  invalid_app_disconnect: 'Confirm the app you want to disconnect before trying again.',
  unavailable: 'We could not confirm the result. Check the list before trying again.',
};
const disconnectErrorStatuses: Record<string, number> = { app_connection_changed: 409, app_connection_not_found: 404, invalid_app_disconnect: 400 };

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, noStore);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...noStore, location: new URL(path, origin).href } });
const page = '/apps/connected';
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };

async function form(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > 2048) { await reader.cancel(); return null; } chunks.push(part.value); }
    const all = new Uint8Array(size); let index = 0;
    for (const chunk of chunks) { all.set(chunk, index); index += chunk.length; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(all));
  } catch { return null; } finally { reader.releaseLock(); }
}

export async function handleAppDisconnect(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref(page), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const body = await form(request), keys = ['intent', 'clientId', 'expectedVersion', 'confirmDisconnect'];
  if (!body || keys.some(key => body.getAll(key).length !== 1) || Array.from(body.keys()).some(key => !keys.includes(key))) {
    return error('Invalid disconnect request', 400);
  }
  const clientId = body.get('clientId'), version = Number(body.get('expectedVersion'));
  if (body.get('intent') !== 'disconnect-app' || !connectionClientId(clientId) || !/^[1-9][0-9]{0,8}$/.test(body.get('expectedVersion') ?? '') ||
      body.get('confirmDisconnect') !== 'yes') return error('Confirm the app to disconnect', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/account/connections/${encodeURIComponent(clientId)}/disconnect`,
      { method: 'POST', body: { expectedVersion: version } });
    if (response.status === 401) return redirect(accountLoginHref(page), origin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value = await response.json().catch(() => ({})) as { contract?: string; clientId?: string; disconnected?: boolean; changed?: boolean; error?: string };
    if (response.status === 200 && value.contract === accountConnectionsContract && value.clientId === clientId &&
        value.disconnected === true && typeof value.changed === 'boolean') notice = value.changed ? 'disconnected' : 'unchanged';
    else if (typeof value.error === 'string' && Object.hasOwn(disconnectErrorStatuses, value.error) &&
        disconnectErrorStatuses[value.error] === response.status) notice = value.error;
  } catch { /* An uncertain reply does not establish that the action failed. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, origin);
}
