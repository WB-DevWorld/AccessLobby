import { OrganizationError } from './organizations.js';

/** ADR 023 version-1 organisation types. Codes are stable API values; labels
 * belong to clients. Peer roles (supplier, seller, logistics, warehouse,
 * agency) are not types, and household/family is deferred for safeguarding. */
export const organizationTypes = Object.freeze([
  'business', 'sole_proprietor', 'nonprofit', 'educational_institution', 'association', 'cooperative',
  'community_organization', 'government_institution', 'project_organization', 'informal_group',
] as const);
export type OrganizationType = typeof organizationTypes[number];
/** Only self_described is settable by AccessLobby routes. The other states are
 * reserved for a future, separately approved verification process. */
export const organizationTypeStatuses = Object.freeze(['self_described', 'pending', 'verified', 'rejected'] as const);
export type OrganizationTypeStatus = typeof organizationTypeStatuses[number];
export type OrganizationProfileInput = { organizationType: OrganizationType | null; businessCategory: string | null };
export type OrganizationProfileChange = OrganizationProfileInput & { expected?: OrganizationProfileInput };
export type OrganizationProfile = OrganizationProfileInput & { typeStatus: OrganizationTypeStatus };

const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' &&
  !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
// C0/C1 controls, line/paragraph separators and bidirectional overrides can hide or reorder text.
const unsafeText = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export function parseOrganizationType(value: unknown): OrganizationType | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !(organizationTypes as readonly string[]).includes(value)) return fail(400, 'invalid_organization_type');
  return value as OrganizationType;
}

/** Free text, trimmed, 2–80 characters (Unicode code points, matching PostgreSQL char_length). */
export function parseBusinessCategory(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > 400) return fail(400, 'invalid_business_category');
  const trimmed = value.trim(), length = [...trimmed].length;
  if (length < 2 || length > 80 || unsafeText.test(trimmed)) return fail(400, 'invalid_business_category');
  return trimmed;
}

/** POST /v1/organizations: exact keys; name keeps its existing validation in the store. */
export function parseOrganizationCreateBody(body: unknown): { name: unknown; profile: OrganizationProfileInput } {
  if (!plain(body) || Object.keys(body).some(key => !['name', 'organizationType', 'businessCategory', 'memberName'].includes(key))) {
    return fail(400, 'invalid_organization_request');
  }
  return { name: body.name, profile: { organizationType: parseOrganizationType(body.organizationType),
    businessCategory: parseBusinessCategory(body.businessCategory) } };
}

function exactProfile(value: unknown): OrganizationProfileInput {
  if (!plain(value) || Object.keys(value).length !== 2 || value.organizationType === undefined || value.businessCategory === undefined) {
    return fail(400, 'invalid_organization_request');
  }
  return { organizationType: parseOrganizationType(value.organizationType), businessCategory: parseBusinessCategory(value.businessCategory) };
}

/** PATCH /v1/organizations/:id/profile replaces both fields. Each key is
 * required (null clears it) so a missing field is never mistaken for a change.
 * Optional `expected` holds the two values the person was looking at. */
export function parseOrganizationProfileBody(body: unknown): OrganizationProfileChange {
  if (!plain(body)) return fail(400, 'invalid_organization_request');
  const { expected, ...change } = body;
  return { ...exactProfile(change), ...(Object.hasOwn(body, 'expected') ? { expected: exactProfile(expected) } : {}) };
}

export type OrganizationProfileRow = { organization_type: OrganizationType | null; type_status: OrganizationTypeStatus;
  business_category: string | null };
export const organizationProfileColumns = 'organization_type,type_status,business_category';
export function organizationProfile(row: OrganizationProfileRow): OrganizationProfile {
  return { organizationType: row.organization_type, typeStatus: row.type_status, businessCategory: row.business_category };
}

/** Peer membership projection negotiation (ADR 007, ADR 023, ORG-001). Absent means v0.1. */
export const membershipsContractHeader = 'x-accesslobby-memberships-contract';
export const membershipsContracts = Object.freeze(['accesslobby.memberships.v0.1', 'accesslobby.memberships.v0.2', 'accesslobby.memberships.v0.3'] as const);
export type MembershipsContract = typeof membershipsContracts[number];
export function membershipsContract(value: unknown): MembershipsContract {
  if (value === undefined) return 'accesslobby.memberships.v0.1';
  if (typeof value !== 'string' || !(membershipsContracts as readonly string[]).includes(value)) {
    return fail(400, 'unsupported_memberships_contract');
  }
  return value as MembershipsContract;
}
