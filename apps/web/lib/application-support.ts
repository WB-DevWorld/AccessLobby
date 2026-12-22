import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { safeSupportUrl, supportUrlFromForm } from './legal-links';

/** DEV-004: where people get help with one app. */
export const applicationSupportContract = 'accesslobby.application-support.v0.1';
export const publicApplicationSupportContract = 'accesslobby.public-application-support.v0.1';
export type ApplicationSupport = { application: { id: string; clientId: string; name: string }; siteHost: string; contact: string | null; version: number;
  updatedAt: string | null; hidden: boolean; canChange: boolean };
export type PublicApplicationSupport = { name: string; contact: string | null };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const appName = (value: unknown): value is string => typeof value === 'string' && value.length >= 2 && value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value);
export const appClientId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value);

export function parseApplicationSupport(value: unknown, applicationId: string): ApplicationSupport | null {
  if (!record(value) || value.contract !== applicationSupportContract || !record(value.application) || !adminUuid(value.application.id) ||
      value.application.id.toLowerCase() !== applicationId.toLowerCase() || !appClientId(value.application.clientId) || !appName(value.application.name) ||
      typeof value.siteHost !== 'string' || !/^[a-z0-9.-]{1,253}$/.test(value.siteHost) || !(value.contact === null || safeSupportUrl(value.contact)) ||
      !Number.isSafeInteger(value.version) || !(value.updatedAt === null || (typeof value.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt)))) ||
      typeof value.hidden !== 'boolean' || typeof value.canChange !== 'boolean') return null;
  const { id, clientId, name } = value.application;
  return { application: { id, clientId, name }, siteHost: value.siteHost, contact: value.contact as string | null, version: value.version as number,
    updatedAt: value.updatedAt, hidden: value.hidden, canChange: value.canChange };
}

/** Public read for the help page a sign-in page links to. Null: not listed, or not known right now. */
export async function publicApplicationSupport(clientId: string, fetcher: typeof fetch = fetch): Promise<PublicApplicationSupport | null> {
  const base = process.env.API_INTERNAL_URL;
  if (!base || !appClientId(clientId)) return null;
  try {
    const response = await fetcher(`${base}/v1/app-support/${clientId}`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2_000) });
    const value: unknown = response.ok ? await response.json() : null;
    if (!record(value) || value.contract !== publicApplicationSupportContract || value.clientId !== clientId || !appName(value.name)) return null;
    return { name: value.name, contact: safeSupportUrl(value.contact) };
  } catch { return null; }
}

export const applicationSupportNotices: Record<string, string> = {
  saved: 'Support contact saved.',
  invalid_application_support: 'Use an email address, or an https page on your app’s own site.',
  application_support_changed: 'Someone changed this contact after the page loaded. Check it and try again.',
  application_support_unavailable: 'Resubmit this request before setting a support contact.',
  unavailable: 'The result could not be confirmed. Check the contact below before trying again.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

export async function handleApplicationSupportChange(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/support`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await boundedForm(request);
  if (!form || [...form.keys()].sort().join() !== 'contact,expectedVersion' || !/^\d{1,9}$/.test(form.get('expectedVersion')!)) return error('Invalid support contact', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  const typed = form.get('contact')!.trim(), contact = typed ? supportUrlFromForm(typed) : null;
  if (typed && !contact) return back('invalid_application_support');
  try {
    const response = await dependencies.api(`/v1/applications/${id}/support`, { method: 'POST', body: { contact, expectedVersion: Number(form.get('expectedVersion')) } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null), code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && parseApplicationSupport(result, id)?.contact === contact) return back('saved');
    if (!response.ok && Object.hasOwn(applicationSupportNotices, code)) return back(code);
    if (response.status === 403) return error('Current account access required', 403);
    if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the change was saved. */ }
  return back('unavailable');
}
