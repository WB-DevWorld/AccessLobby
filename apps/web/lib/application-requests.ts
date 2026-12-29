import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** NOTE-002: everything that waits for an answer from the person who manages an app, and the email about new ones. */
export const applicationRequestsContract = 'accesslobby.application-requests.v0.1';
export const applicationRequestsPath = '/apps/manage/requests';
export type WaitingApplication = { id: string; name: string; people: number; services: number; oldestAt: string };
export type ApplicationRequests = { truncated: boolean; applications: WaitingApplication[];
  email: { available: boolean; sending: boolean; address: string | null; failedAt: string | null } };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => text(value, 40) && Number.isFinite(Date.parse(value));
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Anything unexpected is "could not be checked", never "nothing waits". */
export function parseApplicationRequests(value: unknown): ApplicationRequests | null {
  if (!record(value) || value.contract !== applicationRequestsContract || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.applications) || value.applications.length > 100 || !record(value.email)) return null;
  const applications: WaitingApplication[] = [];
  for (const item of value.applications as unknown[]) {
    if (!record(item) || !adminUuid(item.id) || !text(item.name, 120) || !count(item.people) || !count(item.services) ||
        item.people + item.services < 1 || !instant(item.oldestAt)) return null;
    applications.push({ id: item.id.toLowerCase(), name: item.name, people: item.people, services: item.services, oldestAt: item.oldestAt });
  }
  const { available, sending, address, failedAt } = value.email;
  if (typeof available !== 'boolean' || typeof sending !== 'boolean' || !(address === null || text(address, 254)) ||
      !(failedAt === null || address !== null && instant(failedAt))) return null;
  return { truncated: value.truncated, applications, email: { available, sending, address, failedAt } };
}

export const applicationRequestNotices: Record<string, { text: string; good?: true }> = {
  email_on: { text: 'Emails about new requests are on.', good: true },
  email_off: { text: 'Emails about new requests are off. AccessLobby no longer keeps your address for them.', good: true },
  confirmed_email_required: { text: 'Confirm your email address first, then turn this on. Nothing was changed.' },
  no_managed_application: { text: 'You manage no app right now, so there is nothing to email you about.' },
  unavailable: { text: 'We could not confirm whether that was saved. Check the page below before you try again.' },
};

interface Dependencies { hasSession(): Promise<boolean>; api(path: string, init: { method: 'POST'; body: object }): Promise<Response> }
const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);

/** POST /apps/manage/requests/email with `email` = on or off. */
export async function handleApplicationRequestEmail(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(applicationRequestsPath, expectedOrigin);
  const form = await boundedForm(request), choice = form && [...form.keys()].join() === 'email' ? form.get('email') : null;
  if (choice !== 'on' && choice !== 'off') return error('Invalid email choice', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${applicationRequestsPath}?notice=${notice}`, expectedOrigin).href } });
  try {
    const response = await dependencies.api('/v1/application-requests/email', { method: 'POST', body: { on: choice === 'on' } });
    if (response.status === 401) return actionNotSavedRedirect(applicationRequestsPath, expectedOrigin);
    const result: unknown = await response.json().catch(() => null);
    const saved = response.ok ? parseApplicationRequests(result) : null;
    if (saved && (saved.email.address !== null) === (choice === 'on')) return back(`email_${choice}`);
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.status === 409 && Object.hasOwn(applicationRequestNotices, code) && !applicationRequestNotices[code]!.good) return back(code);
    if (response.status === 403) return error('Current account access required', 403);
  } catch { /* A lost response does not say whether the choice was saved. */ }
  return back('unavailable');
}
