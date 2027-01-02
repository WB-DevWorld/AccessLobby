import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid, type AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { validPersonReference, validPersonVersion } from './person-controls-model';

/** ORG-003: an operator suspends an organization that breaks the rules, and lifts the suspension again. */
export const organizationSuspensionContract = 'accesslobby.organization-suspension.v0.1';
export const organizationStandingContract = 'accesslobby.organization-standing.v0.1';

/** What the operator chooses, and what the organization's owners and administrators then read. Null: they only read that it is suspended. */
export const suspensionReasons = {
  terms_broken: { label: 'Broke the terms', told: 'It broke the terms of AccessLobby.' },
  fraud: { label: 'Fraud or deception', told: 'We have reason to believe that it was used to deceive people.' },
  impersonation: { label: 'Pretends to be someone else', told: 'We have reason to believe that it pretends to be another person or company.' },
  security_risk: { label: 'Security risk', told: 'It puts the security of other people or apps at risk.' },
  legal_request: { label: 'Legal request', told: null },
  other: { label: 'Other', told: null },
} as const;
export type SuspensionReason = keyof typeof suspensionReasons;
type Status = 'active' | 'suspended';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const status = (value: unknown): value is Status => value === 'active' || value === 'suspended';
const reason = (value: unknown): value is SuspensionReason => typeof value === 'string' && Object.hasOwn(suspensionReasons, value);

export interface SuspensionChange { version: string; status: Status; reason: SuspensionReason | null; reference: string; changedBy: string; changedAt: string }
export interface AdminOrganizationSuspension {
  organization: { id: string; name: string; status: Status; version: string; frozen?: boolean };
  reach: { members: number; installations: number; services: number; applications: number };
  activeApplications: { id: string; name: string }[]; changes: SuspensionChange[]; permission: 'allowed' | 'role_required' | 'own_organization';
}
export function parseAdminOrganizationSuspension(value: unknown, id: string): AdminOrganizationSuspension | null {
  if (!record(value) || value.contract !== organizationSuspensionContract || !record(value.organization) || !record(value.reach) ||
      !Array.isArray(value.activeApplications) || value.activeApplications.length > 25 || !Array.isArray(value.changes) || value.changes.length > 10 ||
      !['allowed', 'role_required', 'own_organization'].includes(value.permission as string)) return null;
  const { organization, reach } = value;
  if (organization.id !== id || !text(organization.name, 120) || !status(organization.status) || !validPersonVersion(organization.version) ||
      ![reach.members, reach.installations, reach.services, reach.applications].every(count) ||
      value.activeApplications.some(app => !record(app) || !adminUuid(app.id) || !text(app.name, 200)) ||
      value.changes.some(item => !record(item) || !validPersonVersion(item.version) || !status(item.status) || !validPersonReference(item.reference) ||
        !adminUuid(item.changedBy) || !instant(item.changedAt) || (item.status === 'suspended' ? !reason(item.reason) : item.reason !== null))) return null;
  return value as unknown as AdminOrganizationSuspension;
}

export const organizationSuspensionNotices: Record<string, string> = {
  suspended: 'Saved. The organization is suspended.',
  active: 'Saved. The suspension is lifted, and everything the organization had works again.',
  operator_step_up_required: 'This decision needs a fresh second sign-in step. Verify access, then submit again.',
  stale_organization_suspension: 'Someone decided about this organization after you opened the page. Nothing was saved. Check it below and try again.',
  organization_name_mismatch: 'The name you typed is not the name of this organization. Nothing was saved.',
  own_organization_suspension: 'You are a member of this organization, and a colleague suspended it. Another operator has to lift this. Nothing was saved.',
  invalid_organization_suspension: 'Choose a reason and check the change reference, then try again. Nothing was saved.',
  unavailable: 'The result could not be confirmed. Check the current state below before you try again.',
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const refuse = (message: string, code: number) => actionFailurePage(message, code, headers);

export async function handleOrganizationSuspension(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return refuse('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return refuse('Origin rejected', 403);
  if (!adminUuid(sourceId)) return refuse('Organization unavailable', 404);
  const id = sourceId.toLowerCase(), page = `/admin/organizations/${id}/suspension`;
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return refuse('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return refuse('Operator access required', 403);
  if (access.state !== 'ready') return refuse('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return refuse('Identity operator access required', 403);
  const form = await boundedForm(request), wanted = form?.get('status'), fields = ['status', 'expectedVersion', 'reference', ...(wanted === 'suspended' ? ['reason', 'confirmationName'] : [])];
  if (!form || !status(wanted) || fields.some(key => form.getAll(key).length !== 1) || [...form.keys()].some(key => !fields.includes(key)) ||
      !validPersonVersion(form.get('expectedVersion'))) return refuse('Invalid suspension change', 400);
  const done = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  const reference = form.get('reference')!.trim(), why = wanted === 'suspended' ? form.get('reason') : null, name = wanted === 'suspended' ? form.get('confirmationName')!.trim() : null;
  if (!validPersonReference(reference) || (wanted === 'suspended' && !reason(why))) return done('invalid_organization_suspension');
  try {
    const response = await dependencies.api(`/v1/admin/organizations/${id}/suspension`, { method: 'POST',
      body: { status: wanted, reason: why, reference, expectedVersion: form.get('expectedVersion')!, confirmationName: name } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return done('operator_step_up_required');
    if (response.ok) return done(record(value) && value.contract === organizationSuspensionContract && record(value.organization) &&
      value.organization.id === id && value.organization.status === wanted ? wanted : 'unavailable');
    if (record(value) && typeof value.error === 'string' && Object.hasOwn(organizationSuspensionNotices, value.error)) return done(value.error);
    if (response.status === 403) return refuse('Identity operator access required', 403);
  } catch { /* A lost answer does not say whether the change was made. */ }
  return done('unavailable');
}

/** What a member may read while their organization is suspended. */
export interface OrganizationStanding { id: string; name: string; role: 'owner' | 'administrator' | 'member'; status: Status; since: string | null; reason: SuspensionReason | null;
  /** OWN-006: not suspended by AccessLobby, but frozen until there is a second owner. Only an owner gets the people to choose from. */
  frozen?: { candidates: { personId: string; role: 'administrator' | 'member'; name: string | null }[] } }
const frozen = (value: unknown) => value === undefined || record(value) && Array.isArray(value.candidates) && value.candidates.length <= 100 &&
  value.candidates.every(item => record(item) && adminUuid(item.personId) && (item.role === 'administrator' || item.role === 'member') && (item.name === null || text(item.name, 160)));
export function parseOrganizationStanding(value: unknown, id: string): OrganizationStanding | null {
  if (!record(value) || value.contract !== organizationStandingContract || !record(value.organization)) return null;
  const { organization } = value;
  return organization.id === id && text(organization.name, 120) && ['owner', 'administrator', 'member'].includes(organization.role as string) &&
    status(organization.status) && (organization.since === null || instant(organization.since)) && (organization.reason === null || reason(organization.reason)) && frozen(organization.frozen)
    ? organization as unknown as OrganizationStanding : null;
}
/** Null when the organization is not suspended, is not theirs, or could not be read: the page then says what it always said. */
export async function loadSuspendedStanding(id: string, api: (path: string) => Promise<Response>): Promise<OrganizationStanding | null> {
  try {
    const response = await api(`/v1/organizations/${id}/standing`);
    const standing = response.ok ? parseOrganizationStanding(await response.json(), id) : null;
    return standing?.status === 'suspended' ? standing : null;
  } catch { return null; }
}
