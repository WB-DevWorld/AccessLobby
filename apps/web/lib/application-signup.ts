import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import type { AdminAccess } from './admin-model';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

/** ADR 033: whether new people can join one app. Separate from who may enter
 * (admission) and who sees it listed (visibility). */
export const applicationSignupContract = 'accesslobby.application-signup.v0.1';
const coreClients = ['accesslobby-web', 'accesslobby-api'];

export type ApplicationSignup = {
  id: string; clientId: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled';
  admission: 'authenticated_open' | 'grant_required';
  signup: { open: boolean; version: string; changedAt: string | null; changedBy: string | null;
    changedAs: 'owner' | 'operator' | null; reference: string | null };
};
export type ApplicationSignupDetail = { application: ApplicationSignup; members: number; accessLobbySignupOpen: boolean; canChange: boolean };
export type ApplicationSignupPage = { accessLobbySignupOpen: boolean; applications: (ApplicationSignup & { members: number })[]; nextCursor: string | null };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const validSignupVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) < 9223372036854775807n;
export const validSignupReference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
const date = (value: unknown) => value === null || (typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)));
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function parseSignupApplication(value: unknown): ApplicationSignup | null {
  if (!record(value) || !adminUuid(value.id) || typeof value.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(value.clientId) ||
      typeof value.name !== 'string' || value.name.length < 1 || value.name.length > 120 || /[\x00-\x1f\x7f]/.test(value.name) ||
      !['requested', 'active', 'suspended', 'cancelled'].includes(String(value.status)) ||
      !['authenticated_open', 'grant_required'].includes(String(value.admission)) || !record(value.signup)) return null;
  const s = value.signup;
  if (typeof s.open !== 'boolean' || !validSignupVersion(s.version) || !date(s.changedAt) ||
      !(s.changedBy === null || adminUuid(s.changedBy)) || !(s.changedAs === null || s.changedAs === 'owner' || s.changedAs === 'operator') ||
      !(s.reference === null || validSignupReference(s.reference))) return null;
  return { id: value.id.toLowerCase(), clientId: value.clientId, name: value.name, status: value.status as ApplicationSignup['status'],
    admission: value.admission as ApplicationSignup['admission'],
    signup: { open: s.open, version: s.version, changedAt: s.changedAt as string | null, changedBy: s.changedBy as string | null,
      changedAs: s.changedAs as ApplicationSignup['signup']['changedAs'], reference: s.reference as string | null } };
}

export function parseApplicationSignupDetail(value: unknown): ApplicationSignupDetail | null {
  if (!record(value) || value.contract !== applicationSignupContract || !count(value.members) ||
      typeof value.accessLobbySignupOpen !== 'boolean' || typeof value.canChange !== 'boolean') return null;
  const application = parseSignupApplication(value.application);
  if (!application) return null;
  // Never offer a switch for AccessLobby itself or a cancelled request.
  if (value.canChange && (coreClients.includes(application.clientId) || application.status === 'cancelled')) return null;
  return { application, members: value.members, accessLobbySignupOpen: value.accessLobbySignupOpen, canChange: value.canChange };
}

export function parseApplicationSignupPage(value: unknown): ApplicationSignupPage | null {
  if (!record(value) || value.contract !== applicationSignupContract || typeof value.accessLobbySignupOpen !== 'boolean' ||
      !Array.isArray(value.applications) || value.applications.length > 50 ||
      !(value.nextCursor === null || adminUuid(value.nextCursor))) return null;
  const applications: ApplicationSignupPage['applications'] = [];
  for (const item of value.applications) {
    const app = parseSignupApplication(item);
    if (!app || !record(item) || !count(item.members)) return null;
    applications.push({ ...app, members: item.members });
  }
  return { accessLobbySignupOpen: value.accessLobbySignupOpen, applications, nextCursor: value.nextCursor as string | null };
}

type SignupRules = { status: ApplicationSignup['status']; admission: ApplicationSignup['admission']; signup: { open: boolean } };

const notActive: Record<ApplicationSignup['status'], string> = {
  active: '',
  requested: 'This app is not active yet, so nobody can enter it. Once it is active, these rules apply. ',
  suspended: 'This app is suspended, so nobody can enter it. If it is made active again, these rules apply. ',
  cancelled: 'This request is cancelled, so nobody can enter the app. If it is resubmitted and activated, these rules apply. ',
};

/** Who can actually get in, from the same facts app entry checks: the app's
 * status, its entry policy, its sign-up switch and the AccessLobby switch. */
export function effectiveSignup(app: SignupRules, accessLobbyOpen: boolean) {
  const state = joinRules(app.signup.open, app.admission === 'grant_required', accessLobbyOpen);
  return { ...state, detail: notActive[app.status] + state.detail };
}

function joinRules(open: boolean, grantRequired: boolean, accessLobbyOpen: boolean) {
  const platform = accessLobbyOpen ? '' : ' New AccessLobby accounts are also closed for everyone right now.';
  if (grantRequired) {
    if (!open) return { tone: 'warning' as const, label: 'Closed, entry by grant',
      detail: `New accounts cannot be started from this app. People with a current entry grant can still enter, even for the first time. Returning members need one too.${platform}` };
    if (!accessLobbyOpen) return { tone: 'neutral' as const, label: 'Existing accounts, entry by grant',
      detail: 'New AccessLobby accounts are closed for everyone right now. People who already have an account need a current entry grant to enter this app.' };
    return { tone: 'success' as const, label: 'Open, entry by grant',
      detail: 'People can create an AccessLobby account from this app, but each person needs a current entry grant to enter it.' };
  }
  if (!open) return { tone: 'warning' as const, label: 'Closed to new members',
    detail: `Only people who have entered this app before can enter it. Anyone else is refused, even with an AccessLobby account.${platform}` };
  if (!accessLobbyOpen) return { tone: 'neutral' as const, label: 'Open to existing AccessLobby accounts',
    detail: 'New AccessLobby accounts are closed for everyone right now, so only people who already have an AccessLobby account can join.' };
  return { tone: 'success' as const, label: 'Open', detail: 'Anyone can create an AccessLobby account and join.' };
}

/** What flipping the switch would do, in the words the page shows afterwards.
 * The page already says when the app is not active, so this does not repeat it. */
export function signupChangeEffect(app: SignupRules, accessLobbyOpen: boolean) {
  const open = !app.signup.open, grantRequired = app.admission === 'grant_required';
  const { detail } = joinRules(open, grantRequired, accessLobbyOpen);
  return open ? detail : `${detail} ${grantRequired ? 'Existing grants and sessions are kept.' : 'Existing members and sessions are kept.'}`;
}

export const applicationSignupNotices: Record<string, string> = {
  opened: 'Saved: sign-up is open. It takes effect within a few seconds. The status here says who can enter now.',
  closed: 'Saved: sign-up is closed. It takes effect within a few seconds. The status here says who can still enter.',
  unchanged: 'Nothing changed: sign-up was already set that way.',
  operator_step_up_required: 'Changing sign-up needs a fresh second sign-in step. Verify access, then try again.',
  stale_signup_change: 'Someone changed this setting after the page loaded. Nothing was saved. Review the current setting and try again.',
  invalid_signup_change: 'Check the change reference and try again.',
  application_signup_unavailable: 'A cancelled request has no sign-up setting. Resubmit it first.',
  protected_application: 'AccessLobby’s own sign-up is changed on the Sign-up page of the operator console.',
  application_not_found: 'This app is unavailable.',
  unavailable: 'The result could not be confirmed. Reload the page to see the current setting before trying again.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, expectedOrigin: string) => new Response(null,
  { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });
type Api = (path: string, init: { method: string; body: object }) => Promise<Response>;

function exactFields(form: URLSearchParams, required: string[], optional: string[] = []) {
  return required.every(key => form.getAll(key).length === 1) && optional.every(key => form.getAll(key).length <= 1) &&
    Array.from(form.keys()).every(key => required.includes(key) || optional.includes(key));
}

/** Map the API answer to a notice, binding success to the exact change asked for. */
async function forward(api: Api, path: string, body: { open: boolean; expectedVersion: string; reference?: string },
  appId: string): Promise<{ notice: string } | { status: number }> {
  let notice = 'unavailable';
  try {
    const response = await api(path, { method: 'POST', body });
    if (response.status === 401) return { status: 401 };
    const result: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, result)) return { notice: 'operator_step_up_required' };
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && result.contract === applicationSignupContract && typeof result.changed === 'boolean') {
      const app = parseSignupApplication(result.application);
      if (app?.id === appId && app.signup.open === body.open) notice = result.changed ? body.open ? 'opened' : 'closed' : 'unchanged';
    } else if (!response.ok && Object.hasOwn(applicationSignupNotices, code)) notice = code;
    else if (response.status === 403) return { status: 403 };
  } catch { /* A lost response does not say whether the change committed. */ }
  return { notice };
}

type OwnerDependencies = { hasSession: () => Promise<boolean>; api: Api };
/** The app owner's switch on /apps/manage/[id]. No change reference is needed. */
export async function handleOwnerSignupChange(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await boundedForm(request);
  if (!form || !exactFields(form, ['intent', 'open', 'expectedVersion'])) return error('Invalid sign-up change', 400);
  const open = form.get('open'), expectedVersion = form.get('expectedVersion');
  if (form.get('intent') !== 'change-signup' || (open !== 'true' && open !== 'false') || !validSignupVersion(expectedVersion)) {
    return error('Invalid sign-up change', 400);
  }
  const result = await forward(dependencies.api, `/v1/applications/${id}/signup`, { open: open === 'true', expectedVersion }, id);
  if ('status' in result) return result.status === 401 ? actionNotSavedRedirect(page, expectedOrigin) : error('Current account access required', 403);
  return redirect(`${page}?signup=${encodeURIComponent(result.notice)}#signup`, expectedOrigin);
}

type AdminAccessResult = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type AdminDependencies = { getAccess: () => Promise<AdminAccessResult>; api: Api };
/** Platform owners, admins and application operators, for any app. Needs step-up and a reference. */
export async function handleOperatorSignupChange(request: Request, expectedOrigin: string, appId: string, dependencies: AdminDependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/admin/applications/${id}/signup`;
  let access: AdminAccessResult;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.manageRegistration !== true) return error('Sign-up access required', 403);
  const form = await boundedForm(request);
  if (!form || !exactFields(form, ['intent', 'open', 'expectedVersion', 'reference'])) return error('Invalid sign-up change', 400);
  const open = form.get('open'), expectedVersion = form.get('expectedVersion'), reference = form.get('reference')?.trim();
  if (form.get('intent') !== 'change-signup' || (open !== 'true' && open !== 'false') || !validSignupVersion(expectedVersion) ||
      !validSignupReference(reference)) return error('Invalid sign-up change', 400);
  const result = await forward(dependencies.api, `/v1/admin/applications/${id}/signup`,
    { open: open === 'true', expectedVersion, reference }, id);
  if ('status' in result) return result.status === 401 ? actionNotSavedRedirect(page, expectedOrigin) : error('Sign-up access required', 403);
  return redirect(`${page}?notice=${encodeURIComponent(result.notice)}`, expectedOrigin);
}
