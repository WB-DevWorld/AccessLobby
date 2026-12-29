import { actionFailurePage } from './action-failure';
import { higherRole, mergeRole, type HigherRole, type MergeRole } from './account-merge';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** MRG-001: a member joins two accounts. Owners see it for 7 days, and can stop it or agree to the higher role. */
export const organizationMergesContract = 'accesslobby.organization-account-merges.v0.1';
export type OrganizationMerge = { id: string; closingPersonId: string; stayingPersonId: string; endsAt: string; role: MergeRole; stayingRole: MergeRole | null; higherRole: HigherRole };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function parseOrganizationMerges(value: unknown, organizationId: string): OrganizationMerge[] | null {
  if (!record(value) || value.contract !== organizationMergesContract || value.organizationId !== organizationId.toLowerCase() || !Array.isArray(value.merges) || value.merges.length > 50) return null;
  const merges: OrganizationMerge[] = [];
  for (const item of value.merges) {
    if (!record(item) || !adminUuid(item.id) || !adminUuid(item.closingPersonId) || !adminUuid(item.stayingPersonId) || typeof item.endsAt !== 'string' || !Number.isFinite(Date.parse(item.endsAt)) ||
        !mergeRole(item.role) || !(item.stayingRole === null || mergeRole(item.stayingRole)) || !higherRole(item.higherRole)) return null;
    merges.push({ id: item.id, closingPersonId: item.closingPersonId, stayingPersonId: item.stayingPersonId, endsAt: item.endsAt, role: item.role, stayingRole: item.stayingRole, higherRole: item.higherRole });
  }
  return merges;
}
/** Null when it could not be read: the page then says so, because an owner may have days left to object. */
export async function loadOrganizationMerges(organizationId: string, api: (path: string) => Promise<Response>): Promise<OrganizationMerge[] | null> {
  try {
    const response = await api(`/v1/organizations/${organizationId.toLowerCase()}/account-merges`);
    return response.status === 200 ? parseOrganizationMerges(await response.json(), organizationId) : null;
  } catch { return null; }
}

export const organizationMergeNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  stopped: { text: 'Stopped. Both accounts stay as they are.', role: 'status' },
  role_agreed: { text: 'Saved. The account that stays gets the higher role when the accounts are joined.', role: 'status' },
  account_merge_not_found: { text: 'This has already ended. Check the members list.', role: 'alert' },
  own_account_merge: { text: 'These are your own accounts. Another owner decides here.', role: 'alert' },
  account_merge_role_not_needed: { text: 'No agreement is needed for this role any more.', role: 'alert' },
  membership_permission_denied: { text: 'Only an owner can decide this. Nothing was changed.', role: 'alert' },
  unavailable: { text: 'We could not confirm the result. Check below before you try again.', role: 'alert' },
};
const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (reason: string, status: number) => actionFailurePage(reason, status, noStore);

/** POST /organizations/[id]/account-merges/action */
export async function handleOrganizationMergeAction(request: Request, origin: string, organizationId: string, dependencies: {
  hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> }): Promise<Response> {
  if (!adminUuid(organizationId)) return error('Organization unavailable', 404);
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  const org = organizationId.toLowerCase(), page = `/organizations/${org}`;
  try { if (!await dependencies.hasSession()) return actionNotSavedRedirect(page, origin); } catch { return error('Account access unavailable', 503); }
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || Number(request.headers.get('content-length') ?? 0) > 1024) return error('Invalid request', 400);
  const form = new URLSearchParams(await request.text().catch(() => '')), action = form.get('action'), mergeId = form.get('mergeId');
  if (form.size !== 2 || (action !== 'stop' && action !== 'agree_role') || !adminUuid(mergeId)) return error('Invalid request', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...noStore, location: new URL(`${page}?accountMerge=${notice}#account-merges`, origin).href } });
  try {
    const response = await dependencies.api(`/v1/organizations/${org}/account-merges/${mergeId.toLowerCase()}`, { method: 'POST', body: { action } });
    if (response.status === 401) return actionNotSavedRedirect(page, origin);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const merges = parseOrganizationMerges(value, org), item = merges?.find(merge => merge.id === mergeId.toLowerCase());
      if (action === 'stop' && merges && !item) return back('stopped');
      if (action === 'agree_role' && item?.higherRole === 'agreed') return back('role_agreed');
      return back('unavailable');
    }
    const refused = record(value) && typeof value.error === 'string' ? value.error : '';
    if (Object.hasOwn(organizationMergeNotices, refused)) return back(refused);
  } catch { /* A lost reply does not say whether it was saved. */ }
  return back('unavailable');
}
