import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** OWN-002: a personal app's owner hands it to an organization; the
 * organization's owners or administrators accept or decline. */
export const applicationTransfersContract = 'accesslobby.application-transfers.v0.1';

export type ApplicationTransfer = {
  id: string; applicationId: string; clientId: string; applicationName: string; fromPersonId: string;
  organizationId: string; organizationName: string; status: 'pending'; createdAt: string; expiresAt: string;
};
export type ApplicationOwner = { kind: 'person' } | { kind: 'organization'; organizationId: string; organizationName: string };
export type ApplicationTransferState = {
  applicationId: string; owner: ApplicationOwner; transfer: ApplicationTransfer | null;
  eligibleOrganizations: { id: string; name: string }[];
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 120): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

export function parseApplicationTransfer(value: unknown): ApplicationTransfer | null {
  if (!record(value) || !adminUuid(value.id) || !adminUuid(value.applicationId) || typeof value.clientId !== 'string' ||
      !/^[a-z0-9_-]{1,80}$/.test(value.clientId) || !text(value.applicationName) || !adminUuid(value.fromPersonId) ||
      !adminUuid(value.organizationId) || !text(value.organizationName) || value.status !== 'pending' ||
      !instant(value.createdAt) || !instant(value.expiresAt)) return null;
  return { id: value.id.toLowerCase(), applicationId: value.applicationId.toLowerCase(), clientId: value.clientId,
    applicationName: value.applicationName, fromPersonId: value.fromPersonId.toLowerCase(), organizationId: value.organizationId.toLowerCase(),
    organizationName: value.organizationName, status: 'pending', createdAt: value.createdAt, expiresAt: value.expiresAt };
}

export function parseApplicationTransferState(value: unknown, appId: string): ApplicationTransferState | null {
  if (!record(value) || value.contract !== applicationTransfersContract || !adminUuid(value.applicationId) ||
      value.applicationId.toLowerCase() !== appId.toLowerCase() || !record(value.owner) || !Array.isArray(value.eligibleOrganizations) ||
      value.eligibleOrganizations.length > 50) return null;
  const owner = value.owner;
  let parsedOwner: ApplicationOwner;
  if (owner.kind === 'person') parsedOwner = { kind: 'person' };
  else if (owner.kind === 'organization' && adminUuid(owner.organizationId) && text(owner.organizationName)) {
    parsedOwner = { kind: 'organization', organizationId: owner.organizationId.toLowerCase(), organizationName: owner.organizationName };
  } else return null;
  const transfer = value.transfer === null ? null : parseApplicationTransfer(value.transfer);
  if (value.transfer !== null && !transfer) return null;
  const eligible: { id: string; name: string }[] = [];
  for (const item of value.eligibleOrganizations) {
    if (!record(item) || !adminUuid(item.id) || !text(item.name)) return null;
    eligible.push({ id: item.id.toLowerCase(), name: item.name });
  }
  return { applicationId: value.applicationId.toLowerCase(), owner: parsedOwner, transfer, eligibleOrganizations: eligible };
}

export function parseIncomingTransfers(value: unknown, organizationId: string): ApplicationTransfer[] | null {
  if (!record(value) || value.contract !== applicationTransfersContract || !adminUuid(value.organizationId) ||
      value.organizationId.toLowerCase() !== organizationId.toLowerCase() || !Array.isArray(value.transfers) || value.transfers.length > 25) return null;
  const rows = value.transfers.map(parseApplicationTransfer);
  return rows.every(row => row !== null && row.organizationId === organizationId.toLowerCase()) ? rows as ApplicationTransfer[] : null;
}

export const applicationTransferNotices: Record<string, string> = {
  requested: 'Request sent. The organization’s owners and administrators can accept it for 7 days. Nothing changes until then.',
  cancelled: 'Request withdrawn. The app is still yours.',
  accepted: 'Accepted. The app now belongs to this organization, and its owners and administrators manage it.',
  declined: 'Declined. The app stays with the person who asked.',
  application_transfer_pending: 'A request for this app is already waiting. Withdraw it before asking another organization.',
  application_already_organization_owned: 'This app already belongs to an organization.',
  application_transfer_unavailable: 'A cancelled request can’t be moved. Resubmit it first.',
  organization_not_found: 'You can only hand an app to an organization you belong to.',
  too_many_pending_transfers: 'This organization already has 25 requests waiting. Ask its owners to decide on those first.',
  managers_required: 'Your organization has too few owners and administrators, and the time to name more has passed. Name them on its People page, then try again.',
  application_transfer_closed: 'This request is no longer open. It may have expired, been withdrawn, or been decided by someone else.',
  application_transfer_not_found: 'This request is no longer available.',
  unavailable: 'The result could not be confirmed. Reload the page to see the current owner before trying again.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (body: string, status: number) => new Response(body, { status, headers });
const redirect = (path: string, expectedOrigin: string) => new Response(null,
  { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });
type Api = (path: string, init: { method: string; body?: object }) => Promise<Response>;
type Dependencies = { hasSession: () => Promise<boolean>; api: Api };

function exactFields(form: URLSearchParams, required: string[]) {
  return required.every(key => form.getAll(key).length === 1) && Array.from(form.keys()).every(key => required.includes(key));
}

/** One API call; success is bound to the contract and the exact change asked for. */
async function forward(api: Api, path: string, body: object | undefined, success: (result: Record<string, unknown>) => string | null) {
  try {
    const response = await api(path, { method: 'POST', ...(body ? { body } : {}) });
    if (response.status === 401) return { status: 401 as const };
    const result: unknown = await response.json().catch(() => null);
    if (response.ok && record(result) && result.contract === applicationTransfersContract) return { notice: success(result) ?? 'unavailable' };
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (!response.ok && Object.hasOwn(applicationTransferNotices, code)) return { notice: code };
  } catch { /* A lost response does not say whether the change committed. */ }
  return { notice: 'unavailable' };
}

async function begin(request: Request, expectedOrigin: string, page: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  return null;
}

/** /apps/manage/[id]/transfer/action: ask an organization, or withdraw the request. */
export async function handleOwnerTransferAction(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}`;
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  if (!form) return error('Invalid transfer request', 400);
  let result;
  if (form.get('intent') === 'request' && exactFields(form, ['intent', 'organizationId']) && adminUuid(form.get('organizationId'))) {
    const organizationId = form.get('organizationId')!.toLowerCase();
    result = await forward(dependencies.api, `/v1/applications/${id}/transfer`, { organizationId }, value => {
      const transfer = parseApplicationTransfer(value.transfer);
      return transfer?.applicationId === id && transfer.organizationId === organizationId ? 'requested' : null;
    });
  } else if (form.get('intent') === 'cancel' && exactFields(form, ['intent'])) {
    result = await forward(dependencies.api, `/v1/applications/${id}/transfer/cancel`, undefined, value => value.status === 'cancelled' ? 'cancelled' : null);
  } else return error('Invalid transfer request', 400);
  if ('status' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?transfer=${encodeURIComponent(result.notice)}#owner`, expectedOrigin);
}

/** /organizations/[id]/transfers/action: accept or decline a request waiting for this organization. */
export async function handleOrganizationTransferDecision(request: Request, expectedOrigin: string, organizationId: string, dependencies: Dependencies) {
  if (!adminUuid(organizationId)) return error('Organization unavailable', 404);
  const org = organizationId.toLowerCase(), page = `/organizations/${org}`;
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  const decision = form?.get('decision'), transferId = form?.get('transferId');
  if (!form || !exactFields(form, ['decision', 'transferId']) || (decision !== 'accept' && decision !== 'decline') || !adminUuid(transferId)) {
    return error('Invalid transfer decision', 400);
  }
  const result = await forward(dependencies.api, `/v1/application-transfers/${transferId.toLowerCase()}/decision`, { decision }, value => {
    const expected = decision === 'accept' ? 'accepted' : 'declined';
    return value.status === expected && value.transferId === transferId.toLowerCase() && value.organizationId === org ? expected : null;
  });
  if ('status' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?transfer=${encodeURIComponent(result.notice)}#app-transfers`, expectedOrigin);
}
