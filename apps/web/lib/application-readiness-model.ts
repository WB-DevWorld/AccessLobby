import { adminUuid } from './admin-model';

export const applicationReadinessContract = 'accesslobby.application-readiness.v0.1';
export interface ApplicationReadiness {
  application: { id: string; clientId: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled';
    trustClass: 'unreviewed' | 'first_party' | 'external'; activatedAt: string | null };
  prerequisites: { ownerActive: boolean; requestEligible: boolean; configurationValid: boolean;
    recordedOriginProof: { recordedAt: string | null; matchesCallback: boolean };
    review: { decision: 'approved' | 'rejected'; reviewedAt: string; configurationMatches: boolean;
      independent: boolean; authorizationCurrent: boolean } | null; recordedChecksMet: boolean };
  latestJob: { id: string; status: 'queued' | 'running' | 'succeeded' | 'failed'; attempt: number; maxAttempts: number;
    createdAt: string; updatedAt: string; lastError: string | null; retryable: boolean;
    configurationMatches: boolean; reviewMatches: boolean; authorityCurrent: boolean } | null;
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const nullableDate = (value: unknown): value is string | null => value === null || date(value);
const booleans = (value: Record<string, unknown>, keys: string[]) => keys.every(key => typeof value[key] === 'boolean');
const jobErrors = new Set(['activation_lease_lost', 'activation_configuration_changed', 'activation_review_required',
  'activation_authority_changed', 'activation_requester_unavailable', 'activation_application_unavailable',
  'activation_dns_unavailable', 'activation_iam_configuration_mismatch', 'activation_credential_unavailable',
  'activation_private_service_unavailable', 'activation_attempts_exhausted']);

/** Select only documented fields; upstream extras never reach the UI. */
export function parseApplicationReadiness(value: unknown): ApplicationReadiness | null {
  if (!record(value) || value.contract !== applicationReadinessContract || !record(value.application) || !record(value.prerequisites)) return null;
  const app = value.application, prerequisites = value.prerequisites;
  if (!adminUuid(app.id) || !text(app.clientId, 80) || !/^[a-z0-9_-]+$/.test(app.clientId) || !text(app.name, 120) ||
      !['requested', 'active', 'suspended', 'cancelled'].includes(String(app.status)) ||
      !['unreviewed', 'first_party', 'external'].includes(String(app.trustClass)) || !nullableDate(app.activatedAt) ||
      !booleans(prerequisites, ['ownerActive', 'requestEligible', 'configurationValid', 'recordedChecksMet']) ||
      !record(prerequisites.recordedOriginProof)) return null;
  const proof = prerequisites.recordedOriginProof;
  if (!nullableDate(proof.recordedAt) || typeof proof.matchesCallback !== 'boolean' || (proof.matchesCallback && proof.recordedAt === null)) return null;
  let review: ApplicationReadiness['prerequisites']['review'] = null;
  if (prerequisites.review !== null) {
    const source = prerequisites.review;
    if (!record(source) || !['approved', 'rejected'].includes(String(source.decision)) || !date(source.reviewedAt) ||
        !booleans(source, ['configurationMatches', 'independent', 'authorizationCurrent'])) return null;
    review = { decision: source.decision as 'approved' | 'rejected', reviewedAt: source.reviewedAt,
      configurationMatches: source.configurationMatches as boolean, independent: source.independent as boolean,
      authorizationCurrent: source.authorizationCurrent as boolean };
  }
  const requestEligible = app.status === 'requested' && app.trustClass === 'unreviewed';
  const recordedChecksMet = requestEligible && prerequisites.ownerActive === true && prerequisites.configurationValid === true &&
    proof.matchesCallback && review?.decision === 'approved' && review.configurationMatches && review.independent && review.authorizationCurrent;
  if (prerequisites.requestEligible !== requestEligible || prerequisites.recordedChecksMet !== recordedChecksMet) return null;
  let latestJob: ApplicationReadiness['latestJob'] = null;
  if (value.latestJob !== null) {
    const source = value.latestJob;
    if (!record(source) || !adminUuid(source.id) || !['queued', 'running', 'succeeded', 'failed'].includes(String(source.status)) ||
        !Number.isSafeInteger(source.attempt) || Number(source.attempt) < 0 || !Number.isSafeInteger(source.maxAttempts) ||
        Number(source.maxAttempts) < 1 || Number(source.maxAttempts) > 5 || Number(source.attempt) > Number(source.maxAttempts) ||
        !date(source.createdAt) || !date(source.updatedAt) ||
        !(source.lastError === null || (typeof source.lastError === 'string' && jobErrors.has(source.lastError))) ||
        !booleans(source, ['retryable', 'configurationMatches', 'reviewMatches', 'authorityCurrent']) ||
        (source.retryable && (source.status !== 'failed' || Number(source.attempt) >= Number(source.maxAttempts)))) return null;
    latestJob = { id: source.id, status: source.status as NonNullable<ApplicationReadiness['latestJob']>['status'],
      attempt: Number(source.attempt), maxAttempts: Number(source.maxAttempts), createdAt: source.createdAt, updatedAt: source.updatedAt,
      lastError: source.lastError as string | null, retryable: source.retryable as boolean,
      configurationMatches: source.configurationMatches as boolean, reviewMatches: source.reviewMatches as boolean,
      authorityCurrent: source.authorityCurrent as boolean };
  }
  return { application: { id: app.id, clientId: app.clientId, name: app.name,
    status: app.status as ApplicationReadiness['application']['status'], trustClass: app.trustClass as ApplicationReadiness['application']['trustClass'],
    activatedAt: app.activatedAt }, prerequisites: { ownerActive: prerequisites.ownerActive as boolean, requestEligible,
    configurationValid: prerequisites.configurationValid as boolean,
    recordedOriginProof: { recordedAt: proof.recordedAt, matchesCallback: proof.matchesCallback }, review, recordedChecksMet }, latestJob };
}

export function readinessReviewLabel(review: ApplicationReadiness['prerequisites']['review']): string {
  if (!review) return 'Not recorded';
  if (!review.configurationMatches) return 'Earlier configuration';
  if (review.decision === 'rejected') return 'Rejected';
  if (!review.independent) return 'Independent review required';
  if (!review.authorizationCurrent) return 'Reviewer authority changed';
  return 'Approved for current configuration';
}
