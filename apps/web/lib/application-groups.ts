import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** DEV-006: several clients of one app, shown together and labelled live or test. */
export const applicationGroupsContract = 'accesslobby.application-groups.v0.1';
export const applicationGroupsPath = '/apps/manage/groups';
type Owner = { id: string; name: string } | null;
export type GroupedApp = { id: string; clientId: string; name: string; status: 'requested' | 'active' | 'suspended'; visibility: 'discoverable' | 'hidden'; environment: 'live' | 'test' | null };
export type ApplicationGroup = { id: string; name: string; organization: Owner; applications: GroupedApp[] };
export type ApplicationGroups = { groups: ApplicationGroup[]; ungrouped: (GroupedApp & { organization: Owner })[]; truncated: boolean };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);

function owner(value: unknown): Owner {
  if (value === null) return null;
  if (!record(value) || !adminUuid(value.id) || !text(value.name)) throw new Error('Malformed owner');
  return { id: value.id, name: value.name };
}
function app(value: unknown, grouped: boolean): GroupedApp {
  if (!record(value) || !adminUuid(value.id) || !text(value.clientId) || !text(value.name) || !['requested', 'active', 'suspended'].includes(value.status as string) ||
      !['discoverable', 'hidden'].includes(value.visibility as string) || !(grouped ? ['live', 'test'].includes(value.environment as string) : value.environment === null)) throw new Error('Malformed app');
  return { id: value.id, clientId: value.clientId, name: value.name, status: value.status as GroupedApp['status'], visibility: value.visibility as GroupedApp['visibility'],
    environment: value.environment as GroupedApp['environment'] };
}
export function parseApplicationGroups(value: unknown): ApplicationGroups | null {
  if (!record(value) || value.contract !== applicationGroupsContract || !Array.isArray(value.groups) || !Array.isArray(value.ungrouped) || typeof value.truncated !== 'boolean') return null;
  try {
    return { truncated: value.truncated, groups: value.groups.map((group: unknown) => {
      if (!record(group) || !adminUuid(group.id) || !text(group.name) || !Array.isArray(group.applications) || !group.applications.length) throw new Error('Malformed group');
      return { id: group.id, name: group.name, organization: owner(group.organization), applications: group.applications.map((item: unknown) => app(item, true)) };
    }), ungrouped: value.ungrouped.map((item: unknown) => ({ ...app(item, false), organization: owner((item as Record<string, unknown>).organization) })) };
  } catch { return null; }
}

export const applicationGroupNotices: Record<string, string> = {
  saved: 'Saved.',
  invalid_application_group: 'Use a name of 2 to 120 characters, and choose an app and a version.',
  too_many_application_groups: 'You already have 50 groups for this owner. Use one of them.',
  application_group_not_found: 'That group is no longer there. Choose another one.',
  application_not_found: 'You no longer manage that app.',
  application_group_owner_mismatch: 'An app can only join a group with the same owner.',
  unavailable: 'The result could not be confirmed. Check the groups below before trying again.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** The API call one form stands for, or null when the form is not one of ours. */
function change(form: URLSearchParams): { path: string; body: object } | null {
  const fields = [...form.keys()].sort().join(), get = (name: string) => form.get(name) ?? '';
  const appPath = () => `/v1/applications/${get('applicationId').toLowerCase()}/group`;
  if (get('intent') === 'create' && fields === 'applicationId,environment,intent,name') {
    return { path: '/v1/application-groups', body: { name: get('name'), applicationId: get('applicationId'), environment: get('environment') } };
  }
  if (get('intent') === 'rename' && fields === 'groupId,intent,name' && adminUuid(get('groupId'))) return { path: `/v1/application-groups/${get('groupId').toLowerCase()}`, body: { name: get('name') } };
  if (get('intent') === 'place' && fields === 'applicationId,environment,groupId,intent' && adminUuid(get('applicationId')) && adminUuid(get('groupId'))) {
    return { path: appPath(), body: get('environment') === 'out' ? { groupId: null, environment: null } : { groupId: get('groupId'), environment: get('environment') } };
  }
  return null;
}

export async function handleApplicationGroupChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(applicationGroupsPath, expectedOrigin);
  const form = await boundedForm(request), wanted = form && change(form);
  if (!wanted) return error('Invalid app group change', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${applicationGroupsPath}?notice=${notice}`, expectedOrigin).href } });
  try {
    const response = await dependencies.api(wanted.path, { method: 'POST', body: wanted.body });
    if (response.status === 401) return actionNotSavedRedirect(applicationGroupsPath, expectedOrigin);
    const result: unknown = await response.json().catch(() => null), code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && result.contract === applicationGroupsContract && result.saved === true) return back('saved');
    if (!response.ok && Object.hasOwn(applicationGroupNotices, code)) return back(code);
    if (response.status === 403) return error('Current account access required', 403);
  } catch { /* A lost response does not say whether the change was saved. */ }
  return back('unavailable');
}
