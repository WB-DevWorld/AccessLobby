import { actionFailurePage } from './action-failure';
import { adminUuid, type AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

export const applicationLogoContract = 'accesslobby.application-logo.v0.1' as const;
export const maximumLogoBytes = 262_144;
export type ApplicationLogoDetail = { application: { id: string; clientId: string; name: string };
  logo: { png: string | null; version: string; updatedAt: string | null; reference: string | null }; canManage: boolean };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const version = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);

export function parseApplicationLogo(value: unknown): ApplicationLogoDetail | null {
  if (!record(value) || value.contract !== applicationLogoContract || !record(value.application) || !record(value.logo)) return null;
  const app = value.application, logo = value.logo;
  if (!adminUuid(app.id) || typeof app.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(app.clientId) ||
      typeof app.name !== 'string' || app.name.length < 2 || app.name.length > 120 || !version(logo.version) ||
      !(logo.png === null || (typeof logo.png === 'string' && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(logo.png))) ||
      !(logo.updatedAt === null || (typeof logo.updatedAt === 'string' && Number.isFinite(Date.parse(logo.updatedAt)))) ||
      !(logo.reference === null || reference(logo.reference)) || typeof value.canManage !== 'boolean') return null;
  return { application: { id: app.id, clientId: app.clientId, name: app.name },
    logo: { png: logo.png, version: logo.version, updatedAt: logo.updatedAt, reference: logo.reference }, canManage: value.canManage };
}

export const applicationLogoNotices: Record<string, string> = {
  saved: 'Logo saved. Sign-in pages show it within about five minutes.', removed: 'Logo removed. Sign-in pages stop showing it within about five minutes.',
  invalid_application_logo: 'Choose a PNG image no larger than 256 KB.',
  invalid_application_logo_size: 'Use a PNG between 64 and 2048 pixels on each side, and no more than four times as wide as it is tall.',
  stale_application_logo: 'This app or logo changed. Nothing was saved. Check the current logo and submit again.',
  application_logo_unavailable: 'Only active first-party apps can have a logo.',
  protected_application: 'Core AccessLobby services use AccessLobby branding.',
  unavailable: 'The update could not be confirmed. Check the current logo before retrying.',
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);

/** A form with one small image in it. Null when it is something else or far too large. */
export async function imageFormBody(request: Request): Promise<FormData | null> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data;/i.test(type) || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array<ArrayBuffer>[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength;
      // Leave room to explain an image that is only somewhat too large.
      if (length > 8 * maximumLogoBytes) { await reader.cancel(); return null; }
      chunks.push(new Uint8Array(value));
    }
    return await new Response(new Blob(chunks), { headers: { 'content-type': type } }).formData();
  } catch { return null; } finally { reader.releaseLock(); }
}

export async function handleApplicationLogo(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const page = `/admin/applications/${appId.toLowerCase()}/logo`;
  const done = (notice: string) => new Response(null, { status: 303,
    headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.activateApplications !== true) return error('Application operator access required', 403);
  const form = await imageFormBody(request);
  if (!form) return done('invalid_application_logo');
  const removing = form.get('intent') === 'remove', keys = ['intent', 'expectedVersion', 'reference', ...(removing ? [] : ['logo'])];
  if (keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key)) ||
      (!removing && form.get('intent') !== 'save')) return error('Invalid logo request', 400);
  const expectedVersion = form.get('expectedVersion'), changeReference = form.get('reference'), file = form.get('logo');
  if (!version(expectedVersion) || !reference(changeReference)) return error('Invalid logo request', 400);
  if (!removing && (!(file instanceof File) || !file.size || file.size > maximumLogoBytes)) return done('invalid_application_logo');
  const png = removing ? null : Buffer.from(await (file as File).arrayBuffer()).toString('base64');
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/applications/${appId.toLowerCase()}/logo`, {
      method: 'POST', body: { png, expectedVersion, reference: changeReference },
    });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, body)) return operatorStepUpRedirect(page);
    const code = record(body) && typeof body.error === 'string' ? body.error : '';
    if (response.status === 403 && code !== 'protected_application') return error('Application operator access required', 403);
    const parsed = parseApplicationLogo(body);
    if (response.ok && parsed?.application.id === appId.toLowerCase() && parsed.logo.png === png) notice = removing ? 'removed' : 'saved';
    else if (!response.ok && Object.hasOwn(applicationLogoNotices, code)) notice = code;
  } catch { /* A lost response does not establish whether the change was saved. */ }
  return done(notice);
}

/** Public image for sign-in pages, on the web origin so no other site learns who is signing in. */
export async function publishedApplicationLogo(clientId: string, api = process.env.API_INTERNAL_URL): Promise<Response> {
  const empty = (status: number) => new Response(null, { status, headers: { 'cache-control': status === 404 ? 'public, max-age=300' : 'no-store' } });
  if (!/^[a-z0-9_-]{1,80}$/.test(clientId)) return empty(404);
  try {
    const response = await fetch(`${api}/v1/app-logos/${clientId}`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (response.status === 404) return empty(404);
    if (!response.ok || response.headers.get('content-type') !== 'image/png') return empty(503);
    return new Response(await response.arrayBuffer(), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' } });
  } catch { return empty(503); }
}
