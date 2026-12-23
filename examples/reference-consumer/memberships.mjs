// A peer may show the human's AccessLobby memberships; it owns app admission and permissions.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const roles = new Set(['owner', 'administrator', 'member']);

// Opt-in organisation profile (ADR 023). Without the header the API answers
// accesslobby.memberships.v0.1 exactly as before. The type list belongs to the
// v0.2 contract; a new code would arrive as a new contract version.
export const membershipsContractHeader = 'x-accesslobby-memberships-contract';
export const membershipsProfileContract = 'accesslobby.memberships.v0.2';
export const organizationTypes = new Set(['business', 'sole_proprietor', 'nonprofit', 'educational_institution', 'association',
  'cooperative', 'community_organization', 'government_institution', 'project_organization', 'informal_group']);
export const typeStatuses = new Set(['self_described', 'pending', 'verified', 'rejected']);
// v0.2 includes memberships in suspended organizations; `closed` is reserved and not emitted yet.
export const organizationStatuses = new Set(['active', 'suspended']);
const unsafeCodePoint = n => n < 0x20 || n >= 0x7f && n <= 0x9f || n === 0x2028 || n === 0x2029 ||
  n === 0x200e || n === 0x200f || n >= 0x202a && n <= 0x202e || n >= 0x2066 && n <= 0x2069;
const category = value => value === null || typeof value === 'string' && value === value.trim() &&
  [...value].length >= 2 && [...value].length <= 80 && ![...value].some(c => unsafeCodePoint(c.codePointAt(0)));
const profileValid = org => organizationStatuses.has(org.organizationStatus) && (org.organizationType === null || organizationTypes.has(org.organizationType)) &&
  typeStatuses.has(org.typeStatus) && (org.organizationType !== null || org.typeStatus === 'self_described') && category(org.businessCategory);

export async function loadMemberships(api, session, fetcher = fetch, { organizationProfile = false } = {}) {
  if (!session.accessToken) throw new Error('No membership credential');
  const response = await fetcher(`${api}/v1/my-organizations`, {
    redirect: 'error', headers: { authorization: `Bearer ${session.accessToken}`,
      ...(organizationProfile === true ? { [membershipsContractHeader]: membershipsProfileContract } : {}) },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Membership service unavailable');
  const result = await response.json();
  const contract = organizationProfile === true ? membershipsProfileContract : 'accesslobby.memberships.v0.1';
  if (result.contract !== contract || result.person?.id !== session.personId ||
      !Array.isArray(result.organizations) || result.organizations.length > 1000 ||
      result.organizations.some(org => !uuid.test(org?.id) || typeof org.name !== 'string' ||
        org.name.length < 2 || org.name.length > 120 || !roles.has(org.role) ||
        organizationProfile === true && !profileValid(org)) ||
      new Set(result.organizations.map(org => org.id)).size !== result.organizations.length) {
    throw new Error('Membership response rejected');
  }
  return result.organizations;
}

/** ORG-001: the one organization the person chose for this app. Returns { state, choosePath, organization }.
 * choosePath is a path on the AccessLobby website; it is accepted only for this app's own client ID. */
export const membershipsChoiceContract = 'accesslobby.memberships.v0.3';
const choiceStates = new Set(['not_chosen', 'chosen', 'none', 'ended']);
export async function loadSharedOrganization(api, session, clientId, fetcher = fetch) {
  if (!session.accessToken) throw new Error('No membership credential');
  const response = await fetcher(`${api}/v1/my-organizations`, {
    redirect: 'error', headers: { authorization: `Bearer ${session.accessToken}`, [membershipsContractHeader]: membershipsChoiceContract },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Membership service unavailable');
  const result = await response.json(), { choice, organizations } = result;
  if (result.contract !== membershipsChoiceContract || result.person?.id !== session.personId || !choiceStates.has(choice?.state) ||
      choice.path !== `/apps/connected/${clientId}/organization` || !Array.isArray(organizations) ||
      organizations.length !== (choice.state === 'chosen' ? 1 : 0) ||
      organizations.some(org => !uuid.test(org?.id) || typeof org.name !== 'string' || org.name.length < 2 || org.name.length > 120 ||
        !roles.has(org.role) || !profileValid(org))) throw new Error('Membership response rejected');
  return { state: choice.state, choosePath: choice.path, organization: organizations[0] ?? null };
}

export const selectedMembership = (session, organizations) =>
  organizations.find(org => org.id === session.selectedOrganizationId);

/** A suspended organization is shown honestly but confers no authority to act
 * for it (ADR 023, ADR 024). v0.1 rows omit suspended organizations entirely. */
export const mayActForOrganization = org => !!org && (org.organizationStatus === undefined || org.organizationStatus === 'active');

/** Display only. A self-described type is the owner's claim, never proof and
 * never a local permission; only typeStatus 'verified' may be shown as verified. */
export function describeOrganizationType(org) {
  if (!org || org.organizationType === null || org.organizationType === undefined) return 'Type not set';
  const status = { self_described: 'self-described', pending: 'verification pending', verified: 'verified',
    rejected: 'verification not confirmed' }[org.typeStatus];
  return `${org.organizationType} (${status})`;
}
