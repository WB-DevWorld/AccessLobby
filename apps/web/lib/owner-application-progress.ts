import { lifecycleHash, type OwnerApplication } from './application-lifecycle';

export const ownerApplicationProgressContract = 'accesslobby.owner-application-progress.v0.1';
export const ownerProgressPhases = ['active', 'suspended', 'cancelled', 'operator_required', 'domain_required', 'review_required',
  'review_rejected', 'ready_for_operator', 'activation_queued', 'activation_running', 'activation_attention'] as const;
export type OwnerProgressPhase = typeof ownerProgressPhases[number];
export type OwnerApplicationProgress = { phase: OwnerProgressPhase; registryStatus: string; approvalCurrent: boolean; configurationValid: boolean;
  recordedProof: { recordedAt: string | null; matchesCurrentCallback: boolean };
  review: { recordedDecision: 'approved' | 'rejected'; configurationMatches: boolean; independent: boolean; authorizationCurrent: boolean } | null;
  activation: { state: 'queued' | 'running' | 'failed' | 'succeeded'; configurationMatches: boolean; current: boolean } | null;
  canManageEntry: boolean; keysToReplace: number };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const date = (v: unknown) => v === null || (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v);

export function parseOwnerApplicationProgress(value: unknown, app: Pick<OwnerApplication, 'id' | 'configurationHash' | 'status' | 'trustClass' | 'admission'>): OwnerApplicationProgress | null {
  if (!record(value) || value.contract !== ownerApplicationProgressContract || value.applicationId !== app.id ||
      !lifecycleHash(value.configurationHash) || value.configurationHash !== app.configurationHash || value.registryStatus !== app.status ||
      !ownerProgressPhases.includes(value.phase as OwnerProgressPhase) || !record(value.recordedProof) ||
      !date(value.recordedProof.recordedAt) || typeof value.recordedProof.matchesCurrentCallback !== 'boolean' ||
      (value.recordedProof.matchesCurrentCallback && value.recordedProof.recordedAt === null) ||
      typeof value.approvalCurrent !== 'boolean' || typeof value.canManageEntry !== 'boolean' || typeof value.configurationValid !== 'boolean' ||
      !(value.keysToReplace === undefined || (Number.isSafeInteger(value.keysToReplace) && Number(value.keysToReplace) >= 0)) || value.freshDnsChecked !== false || value.consumerUsabilityChecked !== false) return null;
  const r = value.review, a = value.activation;
  if (!(r === null || (record(r) && (r.recordedDecision === 'approved' || r.recordedDecision === 'rejected') &&
      ['configurationMatches', 'independent', 'authorizationCurrent'].every(key => typeof r[key] === 'boolean'))) ||
      !(a === null || (record(a) && typeof a.state === 'string' && ['queued', 'running', 'failed', 'succeeded'].includes(a.state) &&
      typeof a.configurationMatches === 'boolean' && typeof a.current === 'boolean'))) return null;
  const review = r as OwnerApplicationProgress['review'], activation = a as OwnerApplicationProgress['activation'];
  const approvalCurrent = review?.recordedDecision === 'approved' && review.configurationMatches && review.independent && review.authorizationCurrent;
  if (value.approvalCurrent !== approvalCurrent || (activation?.current && (!activation.configurationMatches || !approvalCurrent)) ||
      value.canManageEntry !== (app.status === 'active' && app.trustClass === 'first_party' && app.admission === 'grant_required')) return null;
  let phase: OwnerProgressPhase;
  if (app.status === 'cancelled') phase = 'cancelled';
  else if (app.status === 'suspended') phase = 'suspended';
  else if (!value.configurationValid) phase = 'operator_required';
  else if (app.status === 'active' && app.trustClass === 'first_party') phase = 'active';
  else if (app.status !== 'requested' || app.trustClass !== 'unreviewed') phase = 'operator_required';
  else if (review?.recordedDecision === 'rejected' && review.configurationMatches) phase = 'review_rejected';
  else if (!value.recordedProof.matchesCurrentCallback) phase = 'domain_required';
  else if (!approvalCurrent) phase = 'review_required';
  else if (!activation || !activation.current) phase = 'ready_for_operator';
  else if (activation.state === 'queued') phase = 'activation_queued';
  else if (activation.state === 'running') phase = 'activation_running';
  else phase = 'activation_attention';
  if (value.phase !== phase) return null;
  return { phase, registryStatus: app.status, approvalCurrent, configurationValid: value.configurationValid,
    recordedProof: { recordedAt: value.recordedProof.recordedAt as string | null, matchesCurrentCallback: value.recordedProof.matchesCurrentCallback },
    review: review ? { recordedDecision: review.recordedDecision, configurationMatches: review.configurationMatches,
      independent: review.independent, authorizationCurrent: review.authorizationCurrent } : null,
    activation: activation ? { state: activation.state, configurationMatches: activation.configurationMatches, current: activation.current } : null,
    canManageEntry: value.canManageEntry,
    // An API release from before DEV-003 does not send it.
    keysToReplace: Number(value.keysToReplace ?? 0) };
}

export const ownerProgressCopy: Record<OwnerProgressPhase, { title: string; description: string }> = {
  active: { title: 'Registration active', description: 'The app is registered. Test its sign-in and local permissions separately.' },
  suspended: { title: 'Registration suspended', description: 'Contact your platform operator about this existing connection.' },
  cancelled: { title: 'Request cancelled', description: 'Resubmit below when you are ready. It will need new domain verification and review.' },
  operator_required: { title: 'Operator attention required', description: 'Contact your platform operator to check this connection.' },
  domain_required: { title: 'Verify your domain', description: 'Add the TXT record below, then choose Verify DNS record.' },
  review_required: { title: 'Independent review required', description: 'Ask your platform operator to arrange a current review. A recorded approval may no longer be current.' },
  review_rejected: { title: 'Review needs changes', description: 'Edit or cancel the request below. Changes need domain verification and a new review.' },
  ready_for_operator: { title: 'Ready for the operator’s activation step', description: 'Current recorded prerequisites are present. The operator must recheck DNS and IAM before activation.' },
  activation_queued: { title: 'Activation queued', description: 'The private operator worker has not completed activation. This does not grant anyone app entry.' },
  activation_running: { title: 'Activation marked in progress', description: 'The latest job is recorded as running. Refresh for its stored result, or contact your operator if it does not change.' },
  activation_attention: { title: 'Activation needs operator attention', description: 'Contact your operator to check the recorded activation result. Do not create a replacement request.' },
};
