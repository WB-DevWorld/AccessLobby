import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { memberChangeHref } from './member-changes';
import { readInvitationForm } from './organization-invitation-action';
import { workspacePath, workspaceUuid } from './organization-workspace';

/** OWN-004: an administrator who cannot name a replacement says that they are leaving, and may go two weeks later. */
export const leavingContract = 'accesslobby.organization-leaving.v0.1';
export const leavingNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  announced: { text: 'Saved. The owners and administrators now see that you are leaving.', role: 'status' },
  stays: { text: 'Saved. You are no longer shown as leaving.', role: 'status' },
  owner_names_replacement: { text: 'You are an owner, so you can name a replacement yourself. Do that first.', role: 'alert' },
  unavailable: { text: 'The result could not be confirmed. Check this page before trying again.', role: 'alert' },
};
const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** POST /organizations/[id]/members/leaving/action. */
export async function handleLeavingAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return actionNotSavedRedirect(workspacePath(id), expectedOrigin);
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await readInvitationForm(request), announce = form?.get('announce');
  if (!form || [...form.keys()].length !== 1 || (announce !== 'yes' && announce !== 'no')) return error('Invalid request', 400);
  const page = memberChangeHref(id, { change: 'remove', people: [identity.person.id.toLowerCase()] });
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}&notice=${notice}`, expectedOrigin).href } });
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/leaving`, { method: 'POST', body: { announce: announce === 'yes' } });
    if (response.status === 401) return actionNotSavedRedirect(workspacePath(id), expectedOrigin);
    const value = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok && value?.contract === leavingContract && value.organizationId === id && (value.leavesFrom !== null) === (announce === 'yes')) return back(announce === 'yes' ? 'announced' : 'stays');
    if (!response.ok && typeof value?.error === 'string' && Object.hasOwn(leavingNotices, value.error)) return back(value.error);
    if (response.status === 403) return error('Current organization access required', 403);
  } catch { /* A lost reply does not say whether it was saved. */ }
  return back('unavailable');
}
