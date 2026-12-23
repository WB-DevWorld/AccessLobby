import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import { formBody } from './machine-identity-action';
import { installationsContract, organizationSharingContract, revision, workAppsPath, workNotices, workspaceReference } from './organization-sharing';
import { sharingAppId, sharingPurpose } from './sharing-permissions';

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** POST /organizations/{id}/work-apps/action: accept, decline or remove an outside app, or answer what it asks for. */
export async function handleWorkAppAction(request: Request, organizationId: string, expectedOrigin: string, dependencies: {
  hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!sharingAppId(organizationId)) return error('Invalid organization', 400);
  const page = workAppsPath(organizationId);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await formBody(request), choice = form?.get('choice') ?? '', installation = form?.get('installationId'), expected = form?.get('revision');
  const only = (...allowed: string[]) => [...form!.keys()].every(key => allowed.includes(key));
  let path: string, body: object, contract: string;
  if (form && ['accept', 'decline', 'end'].includes(choice) && sharingAppId(installation) && revision(expected) && only('choice', 'installationId', 'revision', 'workspace')) {
    const workspace = form.get('workspace')?.trim();
    if (choice === 'accept' && !workspaceReference(workspace)) return back('invalid_workspace');
    contract = installationsContract; path = `/v1/organization-installations/${installation}/${choice === 'end' ? 'end' : 'confirmation'}`;
    body = { expectedRevision: expected, ...(choice === 'end' ? {} : { decision: choice }), ...(choice === 'accept' ? { workspaceBindingRef: workspace } : {}) };
  } else if (form && ['allowed', 'refused', 'withdrawn'].includes(choice) && sharingAppId(form.get('applicationId')) && sharingPurpose(form.get('purposeCode')) && sharingAppId(form.get('requestId')) &&
      only('choice', 'applicationId', 'purposeCode', 'requestId', 'wordingHash')) {
    contract = organizationSharingContract; path = `/v1/organizations/${organizationId}/sharing-decisions`;
    body = { applicationId: form.get('applicationId'), purposeCode: form.get('purposeCode'), requestId: form.get('requestId'), wordingHash: form.get('wordingHash'), choice };
  } else return error('Invalid choice', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(path, { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value) && value.contract === contract) {
      const state = record(value.installation) ? value.installation.state : null;
      if (contract === installationsContract) { if (state === { accept: 'confirmed', decline: 'declined', end: 'ended' }[choice]) notice = choice; }
      else if (value.changed === false) notice = 'unchanged'; else if (value.choice === choice) notice = choice;
    } else if (!response.ok && record(value) && typeof value.error === 'string' && Object.hasOwn(workNotices, value.error)) notice = value.error;
  } catch { /* A lost response does not establish whether it was saved. */ }
  return back(notice);
}
