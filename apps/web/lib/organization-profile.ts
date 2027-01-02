import { connectionClientId } from './account-connections';
import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { organizationChoicePage } from './organization-choice';
import { businessCategoryInput, isOrganizationType, parseOrganizationProfile, workspacePath, workspaceUuid,
  type OrganizationProfile, type OrganizationType, type OrganizationTypeStatus } from './organization-workspace';

export { businessCategoryInput, isOrganizationType, parseOrganizationProfile };
export type { OrganizationProfile, OrganizationType, OrganizationTypeStatus };

/** ADR 023 version-1 organisation types. The code is the stable API value;
 * the label and hint are plain words for people. Supplier, seller, logistics,
 * warehouse and agency are peer-local roles, not types. */
export const organizationTypeOptions = [
  { code: 'business', label: 'Business or company', hint: 'A registered company or trading business, such as a hardware retailer.' },
  { code: 'sole_proprietor', label: 'Sole proprietor', hint: 'One person running their own business, registered or not, such as an independent hairdresser.' },
  { code: 'nonprofit', label: 'Nonprofit, charity or NGO', hint: 'Works for a cause rather than for profit.' },
  { code: 'educational_institution', label: 'School or training centre', hint: 'Teaches or trains learners.' },
  { code: 'association', label: 'Association', hint: 'A professional, trade or membership association.' },
  { code: 'cooperative', label: 'Cooperative', hint: 'Owned and run jointly by its members, such as producers or traders.' },
  { code: 'community_organization', label: 'Community organization', hint: 'A local community or neighbourhood group.' },
  { code: 'government_institution', label: 'Government institution', hint: 'A government body or public agency.' },
  { code: 'project_organization', label: 'Project organization', hint: 'A temporary project or initiative.' },
  { code: 'informal_group', label: 'Informal group', hint: 'A small group or team without separate incorporation.' },
] as const satisfies readonly { code: OrganizationType; label: string; hint: string }[];
export const organizationTypeLabel = (value: OrganizationType | null) =>
  value === null ? 'Not set' : organizationTypeOptions.find(option => option.code === value)!.label;
/** Truthful status wording: only a verified status may ever say "Verified". */
export const typeStatusLabels: Record<OrganizationTypeStatus, string> = {
  self_described: 'Self-described', pending: 'Verification pending', verified: 'Verified', rejected: 'Verification not confirmed',
};
/** VER-001: who checked the type. Name and address stay what the organization wrote. */
export const typeStatusDetails: Record<Exclude<OrganizationTypeStatus, 'self_described'>, string> = {
  pending: 'ZeroTrust Verify is checking this type. Until it answers, the type is only what an owner chose.',
  verified: 'ZeroTrust Verify checked this type. The name and business category are still what the organization wrote.',
  rejected: 'ZeroTrust Verify could not confirm this type. It is only what an owner chose.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
type Api = (path: string, init?: { method?: string; body?: object }) => Promise<Response>;
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: Api };

async function readForm(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), parts: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength;
      if (size > 4096) { await reader.cancel(); return null; } parts.push(next.value); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}
/** Exact fields, each exactly once. */
function exact(form: URLSearchParams | null, fields: string[]): form is URLSearchParams {
  return !!form && [...form.keys()].every(key => fields.includes(key)) && fields.every(key => form.getAll(key).length === 1);
}
/** '' means "not set"; anything else must be one of the ten codes. */
function profileFields(form: URLSearchParams, typeField = 'organizationType', categoryField = 'businessCategory'):
  { organizationType: OrganizationType | null; businessCategory: string | null } | null {
  const type = form.get(typeField)!, category = businessCategoryInput(form.get(categoryField)!);
  if (type !== '' && !isOrganizationType(type) || category === undefined) return null;
  return { organizationType: type === '' ? null : type as OrganizationType, businessCategory: category };
}
async function signedIn(dependencies: Dependencies): Promise<CurrentIdentityResult | Response> {
  try { return await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
}
const knownErrors = new Set(['invalid_organization_name', 'invalid_organization_type', 'invalid_business_category', 'invalid_member_name',
  'membership_permission_denied', 'organization_not_found', 'stale_organization_profile']);

/** Native create form: a name plus optional type and category. Success always
 * reads back the stored record: on the organization page, or on the choice page
 * of the app the person came from (ORG-005), where they decide about sharing it. */
export async function handleOrganizationCreateAction(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const redirect = (href: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(href, expectedOrigin).href } });
  const identity = await signedIn(dependencies);
  if (identity instanceof Response) return identity;
  // A form posted after its session ended is never replayed through sign-in.
  if (identity.state === 'restricted') return error('Current account access required', 403);
  const form = await readForm(request), clientId = form?.getAll('clientId').length === 1 ? form.get('clientId') : null;
  const forApp = connectionClientId(clientId), page = forApp ? organizationChoicePage(clientId, form?.get('organizationType')) : '/contexts';
  if (identity.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (identity.state !== 'ready' || identity.person.status !== 'active' || !workspaceUuid(identity.person.id)) return error('Account unavailable', 503);
  if (!exact(form, ['name', 'organizationType', 'businessCategory', ...['memberName', 'clientId'].filter(key => form?.has(key))]) ||
      form.has('clientId') && !forApp) return error('Invalid organization form', 400);
  const next = (query: string) => redirect(`${page}${page.includes('?') ? '&' : '?'}${query}`);
  const failure = (code: string) => next(`error=${encodeURIComponent(code)}`);
  const name = form.get('name')!.trim(), memberName = form.get('memberName')?.trim(), profile = profileFields(form);
  if (name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return failure('invalid_organization_name');
  if (!profile) return failure(isOrganizationType(form.get('organizationType')) || form.get('organizationType') === ''
    ? 'invalid_business_category' : 'invalid_organization_type');
  // Unset optional fields are omitted so the request matches the existing name-only contract.
  const body = { name, ...(profile.organizationType ? { organizationType: profile.organizationType } : {}),
    ...(profile.businessCategory ? { businessCategory: profile.businessCategory } : {}), ...(memberName ? { memberName } : {}) };
  try {
    const response = await dependencies.api('/v1/organizations', { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (record(value) && typeof value.error === 'string' && knownErrors.has(value.error)) return failure(value.error);
      if (response.status === 403) return error('Current account access required', 403);
      return failure('action_unconfirmed');
    }
    if (![200, 201].includes(response.status) || !record(value) || !workspaceUuid(value.id) || value.name !== name || value.role !== 'owner' ||
        // A name-only reply (an API without ADR 023) confirms only a name-only request.
        (value.organizationType ?? null) !== profile.organizationType || (value.businessCategory ?? null) !== profile.businessCategory) {
      return failure('action_unconfirmed');
    }
    return forApp ? next(`created=${value.id.toLowerCase()}`) : redirect(`${workspacePath(value.id)}?notice=created`);
  } catch { return failure('action_unconfirmed'); }
}

/** Owner-only change. The API decides authority; this route only sends an exact,
 * bounded form and redirects to a fresh read of the stored profile. */
export async function handleOrganizationProfileAction(request: Request, expectedOrigin: string, sourceId: unknown,
  dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = workspacePath(sourceId);
  if (!path || !workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  const redirect = (href: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(href, expectedOrigin).href } });
  const login = () => actionNotSavedRedirect(path, expectedOrigin);
  const identity = await signedIn(dependencies);
  if (identity instanceof Response) return identity;
  if (identity.state === 'signed-out') return login();
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active' || !workspaceUuid(identity.person.id)) return error('Account unavailable', 503);
  const form = await readForm(request);
  // The values the page showed. Optional, so a page opened before these fields existed still works.
  const expects = !!form && (form.has('expectedType') || form.has('expectedCategory'));
  if (!exact(form, ['organizationType', 'businessCategory', ...(expects ? ['expectedType', 'expectedCategory'] : [])])) return error('Invalid organization type form', 400);
  const expected = expects ? profileFields(form, 'expectedType', 'expectedCategory') : undefined;
  if (expected === null) return error('Invalid organization type form', 400);
  const profile = profileFields(form), failure = (code: string) => redirect(`${path}?section=settings&error=${encodeURIComponent(code)}`);
  if (!profile) return failure(isOrganizationType(form.get('organizationType')) || form.get('organizationType') === ''
    ? 'invalid_business_category' : 'invalid_organization_type');
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/profile`, { method: 'PATCH', body: { ...profile, ...(expected ? { expected } : {}) } });
    if (response.status === 401) return login();
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (record(value) && typeof value.error === 'string' && knownErrors.has(value.error)) return failure(value.error);
      if (response.status === 403) return error('Current organization access required', 403);
      return failure('action_unconfirmed');
    }
    const saved = response.status === 200 && record(value) ? parseOrganizationProfile(value) : null;
    if (!saved || value === null || (value as Record<string, unknown>).organizationId !== id || saved.organizationType !== profile.organizationType ||
        saved.businessCategory !== profile.businessCategory) return failure('action_unconfirmed');
    // The next GET displays the stored profile and its current status.
    return redirect(`${path}?section=settings&notice=profile`);
  } catch { return failure('action_unconfirmed'); }
}
