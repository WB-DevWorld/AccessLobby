import { actionFailurePage } from './action-failure';
import { lifecycleUuid } from './application-lifecycle';
import { handleApplicationAction } from './application-lifecycle-action';
import { actionNotSavedRedirect } from './auth-return';
import { exportFailurePage } from './export-failure';
import { shownName } from './person-names';
import type { CurrentIdentityResult } from './current-identity-model';

export const applicationGrantsContract = 'accesslobby.application-grants.v0.1' as const;
export const applicationGrantsCsvFilename = 'app-entry-grants.csv';
export const applicationGrantsExportLimit = 1000;
export const applicationGrantsCsvHeader = '"personId","personStatus","grantStatus","effectiveStatus","grantedAt","grantedByPersonId","expiresAt","revokedAt","entryAllowed","name"';
const grantExportByteLimit = 1024 * 1024;
export type ApplicationGrant = { personId: string;
  /** NAM-002: only for a person who signed in to this app or gave a name when they asked. */
  name: string | null; signedIn: boolean; personStatus: 'active' | 'suspended'; status: 'active' | 'revoked';
  grantedAt: string; grantedByPersonId: string; expiresAt: string | null; revokedAt: string | null; expired: boolean };
export type ApplicationGrantsPage = { application: { id: string; clientId: string; name: string; status: 'active'; trustClass: 'first_party'; admission: 'grant_required' };
  grants: ApplicationGrant[]; nextCursor: string | null };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const utcDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === (value.length === 20 ? value.replace(/Z$/, '.000Z') : value);
const nullableDate = (value: unknown): value is string | null => value === null || utcDate(value);
export function grantExpiry(value: unknown, now = Date.now()): string | undefined | false {
  if (value === undefined || value === '') return undefined;
  return utcDate(value) && Date.parse(value) > now ? new Date(value).toISOString() : false;
}
export function parseApplicationGrants(value: unknown, expectedId: string): ApplicationGrantsPage | null {
  if (!record(value) || value.contract !== applicationGrantsContract || !record(value.application) || !Array.isArray(value.grants) || value.grants.length > 25 ||
      !(value.nextCursor === null || lifecycleUuid(value.nextCursor))) return null;
  const app = value.application;
  if (!lifecycleUuid(expectedId) || app.id !== expectedId.toLowerCase() || !lifecycleUuid(app.id) || typeof app.clientId !== 'string' ||
      !/^[a-z0-9_-]{1,80}$/.test(app.clientId) || typeof app.name !== 'string' || app.name.length < 2 || app.name.length > 120 ||
      /[\x00-\x1f\x7f]/.test(app.name) || app.status !== 'active' || app.trustClass !== 'first_party' || app.admission !== 'grant_required') return null;
  const grants: ApplicationGrant[] = [];
  for (const row of value.grants) {
    if (!record(row) || !lifecycleUuid(row.personId) || !lifecycleUuid(row.grantedByPersonId) ||
        !(row.personStatus === 'active' || row.personStatus === 'suspended') || !(row.status === 'active' || row.status === 'revoked') ||
        !utcDate(row.grantedAt) || !nullableDate(row.expiresAt) || !nullableDate(row.revokedAt) || typeof row.expired !== 'boolean' ||
        !(row.name === undefined || row.name === null || shownName(row.name)) || !(row.signedIn === undefined || typeof row.signedIn === 'boolean') ||
        (row.expired && (row.status !== 'active' || row.expiresAt === null))) return null;
    grants.push({ personId: row.personId, name: typeof row.name === 'string' ? row.name : null, signedIn: row.signedIn === true, grantedByPersonId: row.grantedByPersonId, personStatus: row.personStatus, status: row.status,
      grantedAt: row.grantedAt, expiresAt: row.expiresAt, revokedAt: row.revokedAt, expired: row.expired });
  }
  if (new Set(grants.map(row => row.personId)).size !== grants.length ||
      (value.nextCursor !== null && (grants.length !== 25 || grants.at(-1)?.personId !== value.nextCursor))) return null;
  return { application: { id: app.id, clientId: app.clientId, name: app.name, status: 'active', trustClass: 'first_party', admission: 'grant_required' }, grants, nextCursor: value.nextCursor };
}
const grantSearch = (value: unknown) => value === undefined || typeof value === 'string' && [...value].length <= 80 && [...value.trim()].length !== 1 && !/[\x00-\x1f\x7f]/.test(value);
/** The part after the path for one page of grants, once applicationGrantsHref accepted the same values. */
export function applicationGrantsQuery(after: unknown, q: unknown): string {
  const params = new URLSearchParams();
  if (typeof after === 'string') params.set('after', after.toLowerCase());
  if (typeof q === 'string' && q.trim()) params.set('q', q.trim());
  return params.size ? `?${params}` : '';
}
export function applicationGrantsHref(appId: unknown, after?: unknown, personId?: unknown, q?: unknown): string | null {
  if (!lifecycleUuid(appId) || (after !== undefined && !lifecycleUuid(after)) || (personId !== undefined && !lifecycleUuid(personId)) || !grantSearch(q)) return null;
  const params = new URLSearchParams(applicationGrantsQuery(after, q));
  if (typeof personId === 'string') params.set('personId', personId.toLowerCase());
  return `/apps/manage/${appId.toLowerCase()}/grants${params.size ? `?${params}` : ''}`;
}
export function applicationGrantsExportHref(appId: unknown): string | null {
  return lifecycleUuid(appId) ? `/apps/manage/${appId.toLowerCase()}/grants/export` : null;
}
export const applicationGrantNotices: Record<string, string> = {
  granted: 'Entry granted or renewed.', revoked: 'Entry revoked. Existing sessions follow the app’s checks and expiry.',
  declined: 'Not let in. Their name was removed, and they can ask again after a day.', entry_request_not_found: 'That person is no longer waiting. Check the list below.',
  invalid_expiry: 'Use a future UTC date such as 2027-01-01T18:30:00Z, or leave blank for no expiry.',
  person_not_found: 'We found no active account with that ID. Ask the person to copy “Your AccessLobby ID” from their account page.', application_not_found: 'This app is unavailable to you.',
  application_grants_unavailable: 'You can let people in one by one only when the app is on and its entry rule asks for it.', grant_not_found: 'That person has no access to take away. The list below shows who has.',
  identity_unavailable: 'The change could not be confirmed. Check the current grant before retrying.',
};
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body?: object }) => Promise<Response> };
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });
async function formBody(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > 32768) { await reader.cancel(); return null; } chunks.push(part.value); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}
/** Enhances only grant/revoke. All request, DNS and lifecycle actions retain their existing handler. */
export async function handleApplicationGrantAction(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  const form = await formBody(request);
  if (!signedIn) {
    // Nothing is forwarded. Return the person to the app page they were using.
    const appId = form?.getAll('applicationId');
    return actionNotSavedRedirect(appId?.length === 1 && lifecycleUuid(appId[0]?.trim()) ? `/apps/manage/${appId[0]!.trim().toLowerCase()}` : '/apps/manage', expectedOrigin);
  }
  if (!form || [...new Set(form.keys())].some(key => form.getAll(key).length !== 1)) return error('Invalid app action', 400);
  const intent = form.get('intent')?.trim();
  if (intent !== 'grant' && intent !== 'revoke') {
    const forwardedHeaders = new Headers(request.headers); forwardedHeaders.delete('content-length');
    return handleApplicationAction(new Request(request.url, { method: 'POST', headers: forwardedHeaders, body: form.toString() }), expectedOrigin,
      { hasSession: async () => true, api: dependencies.api });
  }
  const keys = ['intent', 'applicationId', 'personId', 'expiresAt', 'grantView'];
  const appId = form.get('applicationId')?.trim().toLowerCase(), personId = form.get('personId')?.trim().toLowerCase(), view = form.get('grantView');
  const expiry = grantExpiry(form.has('expiresAt') ? form.get('expiresAt') : undefined);
  if ([...form.keys()].some(key => !keys.includes(key)) || !lifecycleUuid(appId) || !lifecycleUuid(personId) || (view !== null && view !== 'detail')) return error('Invalid app action', 400);
  const destination = view === 'detail' ? `/apps/manage/${appId}/grants` : '/apps/manage';
  if (expiry === false) return redirect(`${destination}?notice=invalid_expiry`, expectedOrigin);
  let notice = intent === 'grant' ? 'granted' : 'revoked';
  try {
    const response = await dependencies.api(`/v1/applications/${appId}/grants${intent === 'revoke' ? `/${personId}` : ''}`, {
      method: intent === 'revoke' ? 'DELETE' : 'POST', ...(intent === 'grant' ? { body: { personId, ...(expiry ? { expiresAt: expiry } : {}) } } : {}),
    });
    if (response.status === 401) return actionNotSavedRedirect(view === 'detail' ? `/apps/manage/${appId}` : '/apps/manage', expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) notice = record(body) && typeof body.error === 'string' && Object.hasOwn(applicationGrantNotices, body.error) ? body.error : 'identity_unavailable';
    else if (!record(body) || body.applicationId !== appId || body.personId !== personId || body.status !== (intent === 'grant' ? 'active' : 'revoked') ||
      (intent === 'grant' && body.expiresAt !== (expiry ?? null))) notice = 'identity_unavailable';
  } catch { notice = 'identity_unavailable'; }
  return redirect(`${destination}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}

/** Downloads only the fixed grant columns, never an upstream document with arbitrary content. */
export function validApplicationGrantsCsv(csv: string, count: number): boolean {
  if (!Number.isInteger(count) || count < 0 || count > applicationGrantsExportLimit || !csv.startsWith(applicationGrantsCsvHeader + '\r\n')) return false;
  let index = applicationGrantsCsvHeader.length + 2, rows = 0;
  const seen = new Set<string>();
  while (index < csv.length) {
    const fields: string[] = [];
    while (true) {
      if (csv[index++] !== '"') return false;
      let value = '', closed = false;
      while (index < csv.length) {
        const char = csv[index++];
        if (char !== '"') { value += char; continue; }
        if (csv[index] === '"') { value += '"'; index++; continue; }
        closed = true; break;
      }
      if (!closed || value.length > 120 || /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(value)) return false;
      fields.push(value);
      if (fields.length > 10) return false;
      if (csv[index] === ',') { index++; continue; }
      if (csv.slice(index, index + 2) !== '\r\n') return false;
      index += 2; break;
    }
    if (fields.length !== 10 || !lifecycleUuid(fields[0]) || !['active', 'suspended'].includes(fields[1]!) ||
        !['active', 'revoked'].includes(fields[2]!) || !['active', 'expired', 'revoked'].includes(fields[3]!) ||
        !utcDate(fields[4]) || !lifecycleUuid(fields[5]) || (fields[6] !== '' && !utcDate(fields[6])) ||
        (fields[7] !== '' && !utcDate(fields[7])) || !['true', 'false'].includes(fields[8]!) ||
        (fields[2] === 'revoked' && fields[3] !== 'revoked') || (fields[2] === 'active' && fields[3] === 'revoked') ||
        (fields[3] === 'expired' && fields[6] === '') || fields[8] !== String(fields[1] === 'active' && fields[3] === 'active') ||
        seen.has(fields[0]!.toLowerCase())) return false;
    seen.add(fields[0]!.toLowerCase());
    if (++rows > applicationGrantsExportLimit) return false;
  }
  return rows === count;
}

async function boundedGrantCsv(response: Response): Promise<string | null> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d{1,8}$/.test(declared) || Number(declared) > grantExportByteLimit)) return null;
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
  const identityBytes = !encoding || encoding === 'identity';
  const reader = response.body?.getReader();
  if (!reader) return null;
  let length = 0; const chunks: Uint8Array[] = [];
  try {
    while (true) { const part = await reader.read(); if (part.done) break; length += part.value.byteLength;
      if (length > grantExportByteLimit) { await reader.cancel(); return null; } chunks.push(part.value); }
    // Fetch decodes gzip/br but retains the encoded Content-Length. Its transport
    // validates raw framing; only identity bytes can be compared here.
    if (identityBytes && declared !== null && length !== Number(declared)) return null;
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { return null; } finally { reader.releaseLock(); }
}
type ExportDependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: (path: string) => Promise<Response> };
export async function handleApplicationGrantsExport(request: Request, appId: unknown, dependencies: ExportDependencies): Promise<Response> {
  const exportHeaders = { ...headers, 'x-content-type-options': 'nosniff' };
  const back = lifecycleUuid(appId) ? { href: `/apps/manage/${appId.toLowerCase()}/grants`, label: 'Return to entry grants', returnTo: `/apps/manage/${appId.toLowerCase()}` }
    : { href: '/apps/manage', label: 'Return to developer tools', returnTo: '/apps/manage' };
  const failure = (status: number, code: string) => exportFailurePage(status, code, back, exportHeaders);
  if (request.method !== 'GET') return failure(405, 'method_not_allowed');
  if (!lifecycleUuid(appId)) return failure(404, 'application_not_found');
  if (new URL(request.url).search) return failure(400, 'invalid_grant_export_query');
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return failure(503, 'grant_export_unavailable'); }
  if (identity.state === 'signed-out') return failure(401, 'unauthorized');
  if (identity.state === 'restricted') return failure(403, 'account_access_denied');
  if (identity.state !== 'ready' || identity.person.status !== 'active') return failure(503, 'grant_export_unavailable');
  try {
    const response = await dependencies.api(`/v1/applications/${appId.toLowerCase()}/grants/export`);
    if ([401, 403, 404, 409].includes(response.status)) return failure(response.status,
      response.status === 401 ? 'unauthorized' : response.status === 403 ? 'account_access_denied' :
        response.status === 404 ? 'application_not_found' : 'application_grants_unavailable');
    if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/csv') return failure(502, 'grant_export_unavailable');
    const count = response.headers.get('x-accesslobby-export-count'), truncated = response.headers.get('x-accesslobby-export-truncated');
    if (!count || !/^(?:0|[1-9][0-9]{0,3})$/.test(count) || Number(count) > applicationGrantsExportLimit ||
        !['true', 'false'].includes(truncated ?? '') || (truncated === 'true' && Number(count) !== applicationGrantsExportLimit)) return failure(502, 'grant_export_unavailable');
    const csv = await boundedGrantCsv(response);
    if (csv === null || !validApplicationGrantsCsv(csv, Number(count))) return failure(502, 'grant_export_unavailable');
    return new Response(csv, { headers: { ...exportHeaders, 'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${applicationGrantsCsvFilename}"`,
      'x-accesslobby-export-count': count, 'x-accesslobby-export-truncated': truncated! } });
  } catch { return failure(503, 'grant_export_unavailable'); }
}
