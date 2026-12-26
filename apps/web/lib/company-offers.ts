import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** INST-001 for the app's own team: offer the app to a company, see who took it, withdraw an offer or end it.
 * The company's owners then confirm it and give their people access on their own Apps page. */
export const organizationInstallationsContract = 'accesslobby.organization-installations.v0.1';
const states = ['offered', 'confirmed', 'declined', 'withdrawn', 'expired', 'ended'] as const;
export type CompanyOffer = { id: string; organizationId: string; organizationName: string; state: typeof states[number]; revision: string;
  offeredAt: string; expiresAt: string; decidedAt: string | null; endedAt: string | null };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const name = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);

function offer(value: unknown, appId: string): CompanyOffer | null {
  if (!record(value) || !adminUuid(value.id) || value.applicationId !== appId || !adminUuid(value.organizationId) || !name(value.organizationName) ||
      !states.includes(value.state as never) || typeof value.revision !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value.revision) ||
      !instant(value.offeredAt) || !instant(value.expiresAt) || !(value.decidedAt === null || instant(value.decidedAt)) ||
      !(value.endedAt === null || instant(value.endedAt))) return null;
  return { id: value.id.toLowerCase(), organizationId: value.organizationId.toLowerCase(), organizationName: value.organizationName,
    state: value.state as CompanyOffer['state'], revision: value.revision, offeredAt: value.offeredAt, expiresAt: value.expiresAt,
    decidedAt: value.decidedAt as string | null, endedAt: value.endedAt as string | null };
}
export function parseCompanyOffers(value: unknown, appId: string): CompanyOffer[] | null {
  const id = appId.toLowerCase();
  if (!record(value) || value.contract !== organizationInstallationsContract || value.applicationId !== id || !Array.isArray(value.installations) ||
      value.installations.length > 100) return null;
  const rows = value.installations.map(item => offer(item, id));
  return rows.every(Boolean) ? rows as CompanyOffer[] : null;
}

export const companyOfferNotices: Record<string, string> = {
  offered: 'Offer sent. The company’s owners and administrators see it on their Apps page for 14 days.',
  withdrawn: 'Offer withdrawn.', ended: 'Ended. People at that company can no longer use the app through it.',
  invalid: 'Enter the company’s organization ID, as shown on its organization page.',
  organization_not_found: 'No active organization has that ID. Ask the company to copy it from its organization page.',
  installation_exists: 'That company already has this app, or an offer is waiting for it.',
  application_not_organization_owned: 'Only an app that belongs to an organization can be offered to companies. Move it to your organization first.',
  application_not_active: 'Offer the app once it is active.',
  stale_installation: 'This changed in the meantime. Nothing was saved. Check the list again before retrying.',
  installation_closed: 'This offer or app is already closed.',
  unavailable: 'The change could not be confirmed. Check the list before retrying.',
};
export const companyOfferSuccess = ['offered', 'withdrawn', 'ended'];

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body?: object }) => Promise<Response> };

/** POST /apps/manage/[id]/companies/action: offer to a company (organization ID), or withdraw or end (installation ID and revision). */
export async function handleCompanyOfferAction(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/companies`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await boundedForm(request);
  if (!form) return error('Invalid request', 400);
  const keys = [...form.keys()].sort().join(), intent = form.get('intent');
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
  let path: string, body: object, done: string;
  if (intent === 'offer' && keys === 'intent,organizationId') {
    const organizationId = form.get('organizationId')!.trim().toLowerCase();
    if (!adminUuid(organizationId)) return back('invalid');
    path = `/v1/applications/${id}/installations`; body = { customerOrganizationId: organizationId }; done = 'offered';
  } else if (intent === 'end' && keys === 'installationId,intent,revision' && adminUuid(form.get('installationId')) && /^(0|[1-9][0-9]{0,18})$/.test(form.get('revision')!)) {
    path = `/v1/organization-installations/${form.get('installationId')!.toLowerCase()}/end`; body = { expectedRevision: form.get('revision')! }; done = '';
  } else return error('Invalid request', 400);
  try {
    const response = await dependencies.api(path, { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null), code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && result.contract === organizationInstallationsContract && record(result.installation)) {
      const state = result.installation.state;
      if (done === 'offered' && state === 'offered') return back('offered');
      if (!done && (state === 'withdrawn' || state === 'ended')) return back(state);
    }
    if (!response.ok && Object.hasOwn(companyOfferNotices, code)) return back(code);
    if (response.status === 400) return back('invalid');
  } catch { /* A lost response does not say whether the change was saved. */ }
  return back('unavailable');
}
