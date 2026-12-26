import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminContract, adminUuid, governanceRoles, validOperatorRole, type AdminAccess, type OperatorRole } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { validPersonReference, validPersonVersion } from './person-controls-model';
import { activationContract } from './activation-model';
import { personRolesPath, roleEffects, validLastDay, validRoleState } from './person-roles';

type AccessResult = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
export type Dependencies = { getAccess: () => Promise<AccessResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const headers = { 'cache-control': 'private, no-store, max-age=0' };
export const error = (text: string, status: number) => actionFailurePage(text, status, headers);
export const redirect = (path: string, expectedOrigin: string) => new Response(null,
  { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });

/** ADR 031 notices. Step-up is asked for on the page itself, because these
 * actions need native verification even where the console as a whole does not. */
export const roleChangeNotices: Record<string, string> = {
  granted: 'Role granted. The person’s next console request uses it.',
  revoked: 'Role revoked. The person’s next console request no longer has it.',
  end_changed: 'End date saved. The person keeps the role until then.',
  end_removed: 'End date removed. The person keeps the role until someone removes it.',
  unchanged: 'Nothing changed: the person already had that state.',
  waiting: 'Not changed yet. A second operator must approve this, under Approvals.',
  stale_role_change: 'Something changed after you opened the preview. Nothing was saved. Check it again below.',
  role_preview_required: 'Preview the change before you save it. Nothing was saved.',
  owner_role_cannot_end: 'The owner role cannot have an end date, so that AccessLobby always has an owner.',
  invalid_role_end: 'Choose a last day from today up to one year ahead.',
  invalid_person_id: 'Enter a complete AccessLobby ID.',
  operator_step_up_required: 'Role changes need a fresh second sign-in step. Verify access, then make the change again.',
  platform_owner_required: 'Only a platform owner can change administrator or owner roles, or the roles of an administrator or owner.',
  self_role_change_forbidden: 'You cannot change your own roles. Ask another administrator or owner.',
  last_platform_owner: 'This is the last platform owner. Grant the owner role to someone else first.',
  active_operator_person_required: 'Roles can only be granted to an active person.',
  person_not_found: 'No person has that AccessLobby ID.',
  invalid_role_change: 'Check the person ID, role and change reference, then try again.',
  unavailable: 'The result could not be confirmed. Check the current grants before retrying.',
};

export const roleChangeSucceeded = (notice: string) => ['granted', 'revoked', 'end_changed', 'end_removed', 'unchanged', 'waiting'].includes(notice);

export const registrationNotices: Record<string, string> = {
  saved: 'Saved. Sign-up follows this setting within a few seconds.',
  unchanged: 'Nothing changed: that is already the saved setting.',
  operator_step_up_required: 'Changing sign-up needs a fresh second sign-in step. Verify access, then submit again.',
  stale_registration_change: 'The setting changed after this page loaded. Nothing was saved. Review it and try again.',
  invalid_registration_change: 'Check the change reference and try again.',
  unavailable: 'The result could not be confirmed. Reload the page before retrying.',
};

export async function gate(request: Request, expectedOrigin: string, dependencies: Dependencies, page: string,
  allowed: (access: AdminAccess) => boolean): Promise<Response | URLSearchParams> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: AccessResult;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (!allowed(access.access)) return error('Platform administrator access required', 403);
  const form = await boundedForm(request);
  return form ?? error('Invalid change', 400);
}

export function exactFields(form: URLSearchParams, keys: string[]) {
  return keys.every(key => form.getAll(key).length === 1) && Array.from(form.keys()).every(key => keys.includes(key));
}

export async function handleRoleChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  const form = await gate(request, expectedOrigin, dependencies, '/admin/operators', access => access.capabilities.manageRoles === true);
  if (form instanceof Response) return form;
  if (!exactFields(form, ['intent', 'personId', 'operation', 'role', 'lastDay', 'expectedState', 'reference'])) return error('Invalid role change', 400);
  const personId = form.get('personId')?.trim().toLowerCase(), operation = form.get('operation'), role = form.get('role');
  const reference = form.get('reference')?.trim(), lastDay = form.get('lastDay') || null, expectedState = form.get('expectedState');
  if (form.get('intent') !== 'change-role' || !adminUuid(personId) || (operation !== 'grant' && operation !== 'revoke') ||
      !validOperatorRole(role) || !validPersonReference(reference) || !validRoleState(expectedState) ||
      (lastDay !== null && (operation === 'revoke' || !validLastDay(lastDay)))) return error('Invalid role change', 400);
  const page = personRolesPath(personId, null, true);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/people/${personId}/roles`, { method: 'POST', 
      body: { operation, role, reference, ...(lastDay ? { lastDay } : {}), expectedState } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body = await response.json().catch(() => ({})) as { contract?: string; personId?: string; role?: string; effect?: unknown; error?: string };
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok && body.contract === adminContract && body.personId === personId && body.role === role && body.effect === 'waiting') notice = 'waiting';
    else if (response.ok && body.contract === adminContract && body.personId === personId && body.role === role && (roleEffects as readonly unknown[]).includes(body.effect)) {
      notice = body.effect === 'grant' ? 'granted' : body.effect === 'revoke' ? 'revoked' : body.effect === 'none' ? 'unchanged' : lastDay ? 'end_changed' : 'end_removed';
    } else if (!response.ok && typeof body.error === 'string' && Object.hasOwn(roleChangeNotices, body.error)) notice = body.error;
    else if (response.status === 403) return error('Platform administrator access required', 403);
  } catch { /* A response lost after commit is uncertain; inspect before retry. */ }
  // A stale preview is shown again with its current facts; anything else returns to the person's roles.
  return redirect(personRolesPath(personId, notice === 'stale_role_change' || notice === 'waiting' ? { operation, role, lastDay } : null, true, notice), expectedOrigin);
}

export async function handleRegistrationChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  const form = await gate(request, expectedOrigin, dependencies, '/admin/registration', access => access.capabilities.manageRegistration === true);
  if (form instanceof Response) return form;
  if (!exactFields(form, ['intent', 'enabled', 'reference', 'expectedVersion'])) return error('Invalid sign-up change', 400);
  const enabled = form.get('enabled'), reference = form.get('reference')?.trim(), expectedVersion = form.get('expectedVersion');
  if (form.get('intent') !== 'change-registration' || (enabled !== 'true' && enabled !== 'false') ||
      !validPersonReference(reference) || !validPersonVersion(expectedVersion)) return error('Invalid sign-up change', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api('/v1/admin/registration', { method: 'POST',
      body: { enabled: enabled === 'true', reference, expectedVersion } });
    if (response.status === 401) return actionNotSavedRedirect('/admin/registration', expectedOrigin);
    const body = await response.json().catch(() => ({})) as { contract?: string; changed?: unknown; error?: string };
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok && body.contract === adminContract && typeof body.changed === 'boolean') notice = body.changed ? 'saved' : 'unchanged';
    else if (!response.ok && typeof body.error === 'string' && Object.hasOwn(registrationNotices, body.error)) notice = body.error;
    else if (response.status === 403) return error('Platform administrator access required', 403);
  } catch { /* Uncertain; the page shows the current saved state. */ }
  return redirect(`/admin/registration?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}

/** DIR-001 notices for who may read the directory. */
export const directoryNotices: Record<string, string> = {
  opened: 'Saved. Everyone can read the directory now, without signing in.',
  closed: 'Saved. Only signed-in people can read the directory now.',
  unchanged: 'Nothing changed: that is already the saved setting.',
  operator_step_up_required: 'Changing who sees the directory needs a fresh second sign-in step. Verify access, then submit again.',
  stale_directory_change: 'The setting changed after this page loaded. Nothing was saved. Review it and try again.',
  invalid_directory_change: 'Check the change reference and try again.',
  unavailable: 'The result could not be confirmed. Reload the page before retrying.',
};

export async function handleDirectoryChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  const page = '/admin/directory';
  // The roles that open and close sign-up also decide this.
  const form = await gate(request, expectedOrigin, dependencies, page, access => access.capabilities.manageRegistration === true);
  if (form instanceof Response) return form;
  if (!exactFields(form, ['openToEveryone', 'reference', 'expectedVersion'])) return error('Invalid directory change', 400);
  const choice = form.get('openToEveryone'), reference = form.get('reference')?.trim(), expectedVersion = form.get('expectedVersion');
  if ((choice !== 'true' && choice !== 'false') || !validPersonReference(reference) || !validPersonVersion(expectedVersion)) return error('Invalid directory change', 400);
  const openToEveryone = choice === 'true';
  let notice = 'unavailable';
  try {
    const response = await dependencies.api('/v1/admin/directory', { method: 'POST', body: { openToEveryone, reference, expectedVersion } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body = await response.json().catch(() => ({})) as { changed?: unknown; error?: string };
    // Only the choice that was asked for is reported as saved.
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok && typeof body.changed === 'boolean' && parseDirectorySetting(body)?.openToEveryone === openToEveryone) {
      notice = !body.changed ? 'unchanged' : openToEveryone ? 'opened' : 'closed';
    } else if (!response.ok && typeof body.error === 'string' && Object.hasOwn(directoryNotices, body.error)) notice = body.error;
    else if (response.status === 403) return error('Platform administrator access required', 403);
  } catch { /* Uncertain; the page shows the current saved state. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}

export type DirectorySetting = { openToEveryone: boolean; version: string; reference: string | null; changedAt: string | null };
export function parseDirectorySetting(value: unknown): DirectorySetting | null {
  if (!value || typeof value !== 'object' || (value as { contract?: unknown }).contract !== adminContract) return null;
  const d = (value as { directory?: Record<string, unknown> }).directory;
  if (!d || typeof d !== 'object' || typeof d.openToEveryone !== 'boolean' || !validPersonVersion(d.version)) return null;
  // Version 0 is the untouched default: open, with nobody's reference.
  if (d.version === '0') return d.openToEveryone && d.reference === null && d.changedAt === null
    ? { openToEveryone: true, version: '0', reference: null, changedAt: null } : null;
  return validPersonReference(d.reference) && date(d.changedAt)
    ? { openToEveryone: d.openToEveryone, version: d.version, reference: d.reference, changedAt: d.changedAt as string } : null;
}

export type RegistrationView = {
  recorded: boolean; version: string; enabled: boolean | null; reference: string | null; changedBy: string | null; changedAt: string | null;
  applied: { version: string; enabled: boolean; appliedAt: string; current: boolean } | null;
};
const date = (value: unknown) => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
export function parseRegistration(value: unknown): RegistrationView | null {
  if (!value || typeof value !== 'object' || (value as { contract?: unknown }).contract !== adminContract) return null;
  const r = (value as { registration?: Record<string, unknown> }).registration;
  if (!r || typeof r !== 'object' || typeof r.recorded !== 'boolean' || !validPersonVersion(r.version)) return null;
  if (!r.recorded) return r.version === '0' ? { recorded: false, version: '0', enabled: null, reference: null, changedBy: null, changedAt: null, applied: null } : null;
  if (typeof r.enabled !== 'boolean' || !validPersonReference(r.reference) || !(r.changedBy === null || adminUuid(r.changedBy)) || !date(r.changedAt)) return null;
  const a = r.applied as Record<string, unknown> | null;
  if (a !== null && (typeof a !== 'object' || !validPersonVersion(a.version) || typeof a.enabled !== 'boolean' || !date(a.appliedAt) || typeof a.current !== 'boolean')) return null;
  return { recorded: true, version: r.version, enabled: r.enabled, reference: r.reference, changedBy: r.changedBy as string | null,
    changedAt: r.changedAt as string, applied: a ? { version: a.version as string, enabled: a.enabled as boolean, appliedAt: a.appliedAt as string, current: a.current as boolean } : null };
}

export const assignableRoles = (access: AdminAccess): OperatorRole[] =>
  access.capabilities.manageGovernanceRoles ? ['support_reader', 'application_reviewer', 'identity_operator', 'application_operator', ...governanceRoles]
    : ['support_reader', 'application_reviewer', 'identity_operator', 'application_operator'];

/** ADR 034 notices for the automatic-activation switch on /admin/activations. */
export const automationNotices: Record<string, string> = {
  automation_on: 'Automatic activation is on. Queued jobs start within about 15 seconds.',
  automation_off: 'Automatic activation is off. Queued jobs wait until it is turned back on.',
  unchanged: 'Nothing changed: that is already the saved setting.',
  operator_step_up_required: 'Turning automatic activation on needs a fresh second sign-in step. Verify access, then submit again.',
  stale_automation_change: 'The setting changed after this page loaded. Nothing was saved. Review it and try again.',
  invalid_automation_change: 'Check the change reference and try again.',
  operator_access_denied: 'Only an application operator can change automatic activation.',
  unavailable: 'The result could not be confirmed. Reload the page before retrying.',
};

export async function handleActivationAutomationChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  const page = '/admin/activations';
  const form = await gate(request, expectedOrigin, dependencies, page, access => access.capabilities.activateApplications === true);
  if (form instanceof Response) return form;
  if (!exactFields(form, ['intent', 'enabled', 'reference', 'expectedVersion'])) return error('Invalid automatic activation change', 400);
  const enabled = form.get('enabled'), reference = form.get('reference')?.trim(), expectedVersion = form.get('expectedVersion');
  if (form.get('intent') !== 'change-automation' || (enabled !== 'true' && enabled !== 'false') ||
      !validPersonReference(reference) || !validPersonVersion(expectedVersion)) return error('Invalid automatic activation change', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api('/v1/admin/activation-automation', { method: 'POST',
      body: { enabled: enabled === 'true', reference, expectedVersion } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body = await response.json().catch(() => ({})) as { contract?: string; changed?: unknown; error?: string };
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok && body.contract === activationContract && typeof body.changed === 'boolean') {
      notice = body.changed ? enabled === 'true' ? 'automation_on' : 'automation_off' : 'unchanged';
    } else if (!response.ok && typeof body.error === 'string' && Object.hasOwn(automationNotices, body.error)) notice = body.error;
  } catch { /* Uncertain; the page shows the current saved state. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
