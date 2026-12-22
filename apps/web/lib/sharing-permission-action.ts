import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import { formBody } from './machine-identity-action';
import { sharingAppId, sharingContinue, sharingContract, sharingNotices, sharingPath, sharingPurpose, sharingReturnPath } from './sharing-permissions';

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** POST /apps/sharing/action: allow, do not allow, or stop. The answer covers only the wording the person saw. */
export async function handleSharingAction(request: Request, expectedOrigin: string, dependencies: {
  hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  const form = await formBody(request), choice = form?.get('choice'), app = form?.get('applicationId'), purpose = form?.get('purposeCode');
  // Someone in the middle of signing in to an outside app goes back there once either answer is saved.
  const next = form?.get('continue') ?? null, resume = sharingContinue(next) ? `continue=${next}` : '';
  const known = sharingAppId(app) && sharingPurpose(purpose), onScreen = known && choice !== 'withdrawn';
  const page = onScreen ? `${sharingPath}/${app}/${purpose}` : sharingPath, screen = onScreen && resume ? `${page}?${resume}` : page;
  if (!signedIn) return actionNotSavedRedirect(screen, expectedOrigin);
  const allowed = choice === 'withdrawn' ? ['choice', 'applicationId', 'purposeCode'] : ['choice', 'applicationId', 'purposeCode', 'requestId', 'wordingHash', 'name', 'email', 'organizationId', 'continue'];
  if (!form || !known || !['allowed', 'refused', 'withdrawn'].includes(choice ?? '') || [...form.keys()].some(key => !allowed.includes(key)) ||
      (next !== null && !resume) || (form.get('organizationId') && !sharingAppId(form.get('organizationId'))) || ['name', 'email'].some(key => ![null, 'yes'].includes(form.get(key)))) return error('Invalid sharing choice', 400);
  const share = (key: string) => choice === 'allowed' && form.get(key) === 'yes';
  let notice = 'unavailable', target = resume ? screen : sharingPath, saved = false;
  try {
    const path = `/v1/sharing-permissions/${app}/${purpose}`;
    const response = await dependencies.api(choice === 'withdrawn' ? `${path}/withdrawal` : path, { method: 'POST',
      body: choice === 'withdrawn' ? {} : { requestId: form.get('requestId'), wordingHash: form.get('wordingHash'), choice, name: share('name'), email: share('email'), organizationId: (choice === 'allowed' && form.get('organizationId')) || null } });
    if (response.status === 401) return actionNotSavedRedirect(screen, expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value) && value.contract === sharingContract && typeof value.changed === 'boolean') {
      saved = !value.changed || value.state === choice;
      if (saved) notice = value.changed ? choice! : 'unchanged';
    } else if (!response.ok && record(value) && typeof value.error === 'string' && Object.hasOwn(sharingNotices, value.error)) {
      notice = value.error;
      if (notice === 'sharing_request_changed' || notice === 'needed_item_missing' || notice === 'organization_not_allowed') target = screen;
    }
  } catch { /* A lost response does not establish whether it was saved. */ }
  const location = saved && resume ? `${sharingReturnPath}?${resume}` : `${target}${target.includes('?') ? '&' : '?'}notice=${notice}`;
  return new Response(null, { status: 303, headers: { ...headers, location: new URL(location, expectedOrigin).href } });
}
