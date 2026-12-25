import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import { sharingAppId } from './sharing-permissions';
import { parseStopValue, sharingStopsContract, stopNotices, stoppedPath } from './sharing-stops';

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** POST /organizations/{id}/outside-apps/stopped/action: the company states what it deleted. */
export async function handleStopConfirmation(request: Request, organizationId: string, expectedOrigin: string, dependencies: {
  hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!sharingAppId(organizationId)) return error('Invalid organization', 400);
  const page = stoppedPath(organizationId);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') return error('Invalid deletion statement', 400);
  const text = await request.text();
  // 100 lines of at most 180 characters, plus the encoding of five separators and the field's name.
  if (text.length > 25_000) return error('Invalid deletion statement', 413);
  const form = new URLSearchParams(text), values = form.getAll('stop'), stops = values.map(parseStopValue);
  if ([...form.keys()].some(key => key !== 'stop') || values.length > 100 || new Set(values).size !== values.length || stops.includes(null)) return error('Invalid deletion statement', 400);
  if (!stops.length) return back('none_chosen');
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/organizations/${organizationId}/sharing-stops/confirmation`, { method: 'POST', body: { stops } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value) && value.contract === sharingStopsContract && Number.isSafeInteger(value.confirmed)) notice = value.confirmed ? 'confirmed' : 'unchanged';
    else if (!response.ok && record(value) && typeof value.error === 'string' && Object.hasOwn(stopNotices, value.error)) notice = value.error;
  } catch { /* A lost response does not establish whether it was saved. */ }
  return back(notice);
}
