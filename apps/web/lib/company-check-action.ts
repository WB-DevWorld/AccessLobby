import { actionFailurePage } from './action-failure';
import type { AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { appDecisions, appVersion, companyChecksContract, companyNotices, companyPath, companyReviewNotices, companyReviewPath } from './company-checks';
import { formBody } from './machine-identity-action';
import { machineReference } from './machine-identities';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { installationsContract } from './organization-sharing';
import { sharingAppId, sharingContract } from './sharing-permissions';

type Api = (path: string, init: { method: string; body: object }) => Promise<Response>;
type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const back = (path: string, notice: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${path}?notice=${notice}`, origin).href } });
const contracts: unknown[] = [companyChecksContract, sharingContract, installationsContract];

/** POST /organizations/{id}/outside-apps/action: send the company's details, or what one app asks for. */
export async function handleCompanyAction(request: Request, organizationId: string, expectedOrigin: string,
  dependencies: { hasSession: () => Promise<boolean>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!sharingAppId(organizationId)) return error('Invalid organization', 400);
  const page = companyPath(organizationId);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await formBody(request), intent = form?.get('intent'), only = (...allowed: string[]) => [...form!.keys()].every(key => allowed.includes(key));
  let path: string, body: object, done: string;
  if (form && intent === 'check' && only('intent', 'legalName', 'website', 'privacyNoticeUrl', 'privacyContact', 'acceptedTerms')) {
    path = `/v1/organizations/${organizationId}/company-checks`; done = 'submitted';
    body = Object.fromEntries(['legalName', 'website', 'privacyNoticeUrl', 'privacyContact', 'acceptedTerms'].map(key => [key, form.get(key)]));
  } else if (form && intent === 'request' && sharingAppId(form.get('applicationId')) && only('intent', 'applicationId', 'purposeCode', 'purpose', 'name', 'email', 'work', 'neededReason')) {
    path = `/v1/applications/${form.get('applicationId')}/sharing-requests`; done = 'proposed';
    body = { purposeCode: form.get('purposeCode'), purpose: form.get('purpose')?.replace(/\s+/g, ' '), name: form.get('name'), email: form.get('email'), work: form.get('work'),
      neededReason: form.get('neededReason')?.replace(/\s+/g, ' ').trim() || null };
  } else if (form && intent === 'offer' && sharingAppId(form.get('applicationId')) && only('intent', 'applicationId', 'customerOrganizationId')) {
    path = `/v1/applications/${form.get('applicationId')}/installations`; done = 'offered';
    body = { customerOrganizationId: form.get('customerOrganizationId')?.trim() };
  } else return error('Invalid company action', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(path, { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value) && contracts.includes(value.contract)) notice = done;
    else if (!response.ok && record(value) && typeof value.error === 'string' && Object.hasOwn(companyNotices, value.error)) notice = value.error;
  } catch { /* A lost response does not establish whether it was saved. */ }
  return back(page, notice, expectedOrigin);
}

/** POST /admin/outside-companies/action: decide on a company's details, what an app asks for, or an app itself. */
export async function handleCompanyReview(request: Request, expectedOrigin: string,
  dependencies: { getAccess: () => Promise<Access>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(companyReviewPath, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(companyReviewPath);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  const form = await formBody(request), kind = form?.get('kind'), id = form?.get('id'), decision = form?.get('decision') ?? '';
  const { reviewApplications, activateApplications } = access.access.capabilities;
  if (kind === 'app' && decision === 'activate' ? !activateApplications : !reviewApplications) return error('Operator permission required', 403);
  const app = kind === 'app', version = form?.get('version'), allowed: readonly string[] = app ? appDecisions : ['approved', 'rejected'];
  if (!form || !sharingAppId(id) || (kind !== 'company' && kind !== 'request' && !app) || !allowed.includes(decision) || (app && !appVersion(version)) ||
      [...form.keys()].some(key => !['kind', 'id', 'decision', 'reference', ...(app ? ['version'] : [])].includes(key))) return error('Invalid decision', 400);
  const reference = form.get('reference')?.trim();
  if (!machineReference(reference)) return back(companyReviewPath, 'invalid_reference', expectedOrigin);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/${app ? 'outside-apps' : kind === 'company' ? 'company-checks' : 'sharing-requests'}/${id}/decision`,
      { method: 'POST', body: { decision, reference, ...(app ? { expectedVersion: version } : {}) } });
    if (response.status === 401) return actionNotSavedRedirect(companyReviewPath, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(companyReviewPath);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.status === 403 && code !== 'independent_reviewer_required') return error('Operator permission required', 403);
    if (app && response.ok && record(value) && value.contract === companyChecksContract && value.id === id && value.decision === decision) notice = decision;
    else if (!app && response.ok && record(value) && contracts.includes(value.contract) && value.id === id && value.status === decision && typeof value.changed === 'boolean') notice = value.changed ? decision : 'unchanged';
    else if (!response.ok && Object.hasOwn(companyReviewNotices, code)) notice = code;
  } catch { /* A lost response does not establish whether it was saved. */ }
  return back(companyReviewPath, notice, expectedOrigin);
}
