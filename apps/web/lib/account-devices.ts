import type { CurrentIdentityResult } from './current-identity-model';
import { accountLoginHref } from './auth-return';

export const accountDevicesContract = 'accesslobby.account-devices.v0.1';

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => new Response(text, { status, headers: noStore });
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...noStore, location: new URL(path, origin).href } });
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** SES-006. The browser sends only its confirmation; which sign-in stays is
 * decided by the API from this browser's own session, never by the form. */
export async function handleOtherDevicesSignOut(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' ||
      Number(request.headers.get('content-length') ?? 0) > 1024) return error('Invalid sign-out request', 400);
  const form = new URLSearchParams(await request.text().catch(() => ''));
  if (form.size !== 2 || form.get('intent') !== 'sign-out-other-devices' || form.get('confirmOthers') !== 'yes') {
    return error('Confirm signing out your other devices', 400);
  }
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref('/security'), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  let notice = 'others_unconfirmed';
  try {
    const response = await dependencies.api('/v1/account/devices/end-others', { method: 'POST', body: {} });
    if (response.status === 401) return redirect(accountLoginHref('/security'), origin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value = await response.json().catch(() => ({})) as { contract?: string; othersEnded?: boolean };
    if (response.status === 200 && value.contract === accountDevicesContract && value.othersEnded === true) notice = 'others_ended';
  } catch { /* An uncertain reply does not establish that the action failed. */ }
  return redirect(`/security?notice=${notice}`, origin);
}
