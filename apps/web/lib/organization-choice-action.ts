import { connectionClientId } from './account-connections';
import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { choiceOrganizationId, organizationChoiceApi, organizationChoiceContract, organizationChoiceErrorStatuses, organizationChoicePage } from './organization-choice';

type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });

export async function handleOrganizationChoice(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  const body = await boundedForm(request), keys = ['clientId', 'expectedVersion', 'organization'];
  if (!body || keys.some(key => body.getAll(key).length !== 1) || Array.from(body.keys()).some(key => !keys.includes(key))) return error('Choose one organization, or none', 400);
  const clientId = body.get('clientId'), version = body.get('expectedVersion') ?? '', organization = body.get('organization');
  if (!connectionClientId(clientId) || !/^(?:0|[1-9][0-9]{0,8})$/.test(version) || !(organization === 'none' || choiceOrganizationId(organization))) {
    return error('Choose one organization, or none', 400);
  }
  const page = organizationChoicePage(clientId), organizationId = organization === 'none' ? null : organization;
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return actionNotSavedRedirect(page, origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(organizationChoiceApi(clientId), { method: 'POST', body: { expectedVersion: Number(version), organizationId } });
    if (response.status === 401) return actionNotSavedRedirect(page, origin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value = await response.json().catch(() => ({})) as { contract?: string; clientId?: string; organizationId?: unknown; changed?: unknown; error?: string };
    if (response.status === 200 && value.contract === organizationChoiceContract && value.clientId === clientId &&
        value.organizationId === organizationId && typeof value.changed === 'boolean') notice = value.changed ? 'saved' : 'unchanged';
    else if (value.error === 'app_connection_not_found' && response.status === 404) return redirect('/apps/connected?notice=app_connection_not_found', origin);
    else if (typeof value.error === 'string' && Object.hasOwn(organizationChoiceErrorStatuses, value.error) &&
        organizationChoiceErrorStatuses[value.error] === response.status) notice = value.error;
  } catch { /* A lost reply does not show that nothing was saved. */ }
  return redirect(`${page}?notice=${notice}`, origin);
}
