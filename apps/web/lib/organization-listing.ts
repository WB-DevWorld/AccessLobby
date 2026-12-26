import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminContract, adminUuid } from './admin-model';
import { plainDescription, validDescription } from './application-directory';
import { actionNotSavedRedirect } from './auth-return';
import { parseDirectoryVisibility, type DirectoryVisibility } from './directory-visibility';
import { operatorStepUpDenied } from './operator-step-up-remedy';
import { validPersonReference, validPersonVersion } from './person-controls-model';
import { exactFields, gate, redirect, type Dependencies as OperatorDependencies } from './platform-governance-action';

/** DIR-004: an owner's choice to list an organization publicly, and an operator's power to take a listing down. */
export const organizationListingContract = 'accesslobby.organization-listing.v0.1';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

type Entry = { publicId: string | null; description: string | null; listed: boolean; blocked: boolean; version: string };
export type OrganizationListing = { canChange: boolean; listing: Entry & { openToEveryone: boolean; changedAt: string | null };
  /** INS-003. Null while there has never been a listing. */
  visibility: DirectoryVisibility | null };
function entry(value: unknown): Entry | null {
  return !record(value) || !(value.publicId === null || adminUuid(value.publicId)) || !(value.description === null || validDescription(value.description)) ||
    typeof value.listed !== 'boolean' || typeof value.blocked !== 'boolean' || !validPersonVersion(value.version) ||
    // A listing always has a page and words, and is never up while an operator keeps it down.
    (value.listed && (value.blocked || value.publicId === null || value.description === null)) ? null
    : { publicId: value.publicId, description: value.description, listed: value.listed, blocked: value.blocked, version: value.version };
}
export function parseOrganizationListing(value: unknown, organizationId: string): OrganizationListing | null {
  if (!record(value) || value.contract !== organizationListingContract || value.organizationId !== organizationId.toLowerCase() ||
      typeof value.canChange !== 'boolean' || !record(value.listing)) return null;
  const listing = entry(value.listing), { openToEveryone, changedAt } = value.listing;
  const visibility = value.visibility === null ? null : parseDirectoryVisibility(value.visibility);
  return !listing || (!visibility && (value.visibility !== null || listing.publicId !== null)) || typeof openToEveryone !== 'boolean' || !(changedAt === null || (typeof changedAt === 'string' && Number.isFinite(Date.parse(changedAt)))) ? null
    : { canChange: value.canChange, listing: { ...listing, openToEveryone, changedAt }, visibility };
}

export function organizationListingState({ listing }: OrganizationListing): { tone: 'success' | 'neutral' | 'warning'; label: string; detail: string } {
  if (listing.blocked) return { tone: 'warning', label: 'Taken down', detail: 'AccessLobby took this listing down, so it cannot be listed now. If you think this is wrong, contact AccessLobby support.' };
  if (!listing.listed) return { tone: 'neutral', label: 'Not listed', detail: 'Only members can see this organization. It is not in the public directory.' };
  return listing.openToEveryone ? { tone: 'success', label: 'Public', detail: 'Anyone can find this organization in the directory without signing in.' }
    : { tone: 'success', label: 'Listed', detail: 'Signed-in people can find this organization in the directory. AccessLobby has closed the directory to visitors who are not signed in.' };
}

export const organizationListingNotices: Record<string, string> = {
  listed: 'Saved. The organization is in the public directory now.',
  saved: 'Saved. The organization is not in the public directory.',
  unchanged: 'Nothing changed: these details were already saved.',
  organization_description_required: 'Write a short description first. The directory shows it under the organization’s name.',
  invalid_organization_description: 'Use 10 to 280 characters of plain text, without links, email addresses or phone numbers. Nothing was saved.',
  stale_organization_listing: 'Someone changed these details after you opened the page, so your change was not saved. The details below are the current ones. Make your change again if it is still needed.',
  organization_listing_blocked: 'AccessLobby took this listing down, so it cannot be listed now. Nothing was saved.',
  organization_owner_required: 'Only an organization owner can change this. Nothing was saved.',
  unavailable: 'The result could not be confirmed. Check the details below before trying again.',
};
export const organizationListingSucceeded = (key: string) => ['listed', 'saved', 'unchanged'].includes(key);

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

export async function handleOrganizationListingChange(request: Request, expectedOrigin: string, organizationId: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(organizationId)) return error('Organization unavailable', 404);
  const id = organizationId.toLowerCase(), page = `/organizations/${id}/listing`;
  try { if (!await dependencies.hasSession()) return actionNotSavedRedirect(page, expectedOrigin); }
  catch { return error('Account access unavailable', 503); }
  const form = await boundedForm(request);
  if (!form || !exactFields(form, ['description', 'listed', 'expectedVersion'])) return error('Invalid listing change', 400);
  const description = plainDescription(form.get('description')!) || null, listed = form.get('listed') === 'true', expectedVersion = form.get('expectedVersion');
  if (!['true', 'false'].includes(form.get('listed')!) || !validPersonVersion(expectedVersion)) return error('Invalid listing change', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/listing`, { method: 'POST', body: { description, listed, expectedVersion } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null), code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && typeof result.changed === 'boolean') {
      // Only the exact change asked for is reported as saved.
      const saved = parseOrganizationListing(result, id)?.listing;
      if (saved && saved.listed === listed && saved.description === description) notice = !result.changed ? 'unchanged' : listed ? 'listed' : 'saved';
    } else if (!response.ok && Object.hasOwn(organizationListingNotices, code)) notice = code;
    else if (response.status === 403) return error('Current organization access required', 403);
  } catch { /* A lost response does not say whether the change committed. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}

/** What the operator console shows with an organization record, or null when it could not be read. */
export type OrganizationDirectoryState = Entry;
export const parseOrganizationDirectoryState = entry;
export const listingDecisionNotices: Record<string, string> = {
  blocked: 'Saved. The listing is down, and the owner cannot list the organization again until you allow it.',
  allowed: 'Saved. The owner can choose to list the organization again. It is not listed now.',
  unchanged: 'Nothing changed: that is already the saved decision.',
  operator_step_up_required: 'This decision needs a fresh second sign-in step. Verify access, then submit again.',
  stale_organization_listing: 'The listing changed after this page loaded. Nothing was saved. Review it and try again.',
  invalid_organization_listing: 'Check the change reference and try again.',
  organization_listing_not_found: 'This organization has no listing to decide on.',
  unavailable: 'The result could not be confirmed. Reload the page before retrying.',
};
export async function handleListingDecision(request: Request, expectedOrigin: string, organizationId: string, dependencies: OperatorDependencies) {
  if (!adminUuid(organizationId)) return error('Organization unavailable', 404);
  const id = organizationId.toLowerCase(), page = `/admin/organizations/${id}`;
  const form = await gate(request, expectedOrigin, dependencies, page, access => access.capabilities.manageRegistration === true);
  if (form instanceof Response) return form;
  if (!exactFields(form, ['blocked', 'reference', 'expectedVersion'])) return error('Invalid listing decision', 400);
  const blocked = form.get('blocked') === 'true', reference = form.get('reference')?.trim(), expectedVersion = form.get('expectedVersion');
  if (!['true', 'false'].includes(form.get('blocked')!) || !validPersonReference(reference) || !validPersonVersion(expectedVersion)) return error('Invalid listing decision', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/organizations/${id}/directory`, { method: 'POST', body: { blocked, reference, expectedVersion } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body = await response.json().catch(() => ({})) as { contract?: string; organizationId?: string; directory?: unknown; changed?: unknown; error?: string };
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok && body.contract === adminContract && body.organizationId === id && typeof body.changed === 'boolean' && entry(body.directory)?.blocked === blocked) {
      notice = !body.changed ? 'unchanged' : blocked ? 'blocked' : 'allowed';
    } else if (!response.ok && typeof body.error === 'string' && Object.hasOwn(listingDecisionNotices, body.error)) notice = body.error;
    else if (response.status === 403) return error('Platform administrator access required', 403);
  } catch { /* Uncertain; the page shows the current saved state. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
