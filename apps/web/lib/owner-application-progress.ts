import { lifecycleHash, type OwnerApplication } from './application-lifecycle';
import { isReviewReason, type ReviewReason } from './review-reasons';

export const ownerApplicationProgressContract = 'accesslobby.owner-application-progress.v0.1';
export const ownerProgressPhases = ['active', 'suspended', 'cancelled', 'operator_required', 'domain_required', 'review_required',
  'review_rejected', 'ready_for_operator', 'activation_queued', 'activation_running', 'activation_attention'] as const;
export type OwnerProgressPhase = typeof ownerProgressPhases[number];
export type OwnerApplicationProgress = { phase: OwnerProgressPhase; registryStatus: string; approvalCurrent: boolean; configurationValid: boolean;
  recordedProof: { recordedAt: string | null; matchesCurrentCallback: boolean };
  review: { recordedDecision: 'approved' | 'rejected'; configurationMatches: boolean; independent: boolean; authorizationCurrent: boolean; reason: ReviewReason | null } | null;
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
      ['configurationMatches', 'independent', 'authorizationCurrent'].every(key => typeof r[key] === 'boolean') &&
      // An API release from before REV-001 does not send it.
      (r.reason === undefined || r.reason === null || isReviewReason(r.reason)))) ||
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
      independent: review.independent, authorizationCurrent: review.authorizationCurrent, reason: review.reason ?? null } : null,
    activation: activation ? { state: activation.state, configurationMatches: activation.configurationMatches, current: activation.current } : null,
    canManageEntry: value.canManageEntry,
    // An API release from before DEV-003 does not send it.
    keysToReplace: Number(value.keysToReplace ?? 0) };
}

/** `support`: only a person at AccessLobby can take the next step, so the page shows how to reach one. */
export const ownerProgressCopy: Record<OwnerProgressPhase, { title: string; description: string; support?: true }> = {
  active: { title: 'Your app is on', description: 'People can sign in to it with AccessLobby. Try it once yourself.' },
  suspended: { title: 'Your app is paused', description: 'Nobody can sign in to it now. Contact support to ask why.', support: true },
  cancelled: { title: 'Request cancelled', description: 'Send it again below when you are ready. You prove the web address again and it gets a new review.' },
  operator_required: { title: 'This needs our help', description: 'Contact support so that we can check this app.', support: true },
  domain_required: { title: 'Prove your web address', description: 'Add the TXT record below, then choose Verify DNS record.' },
  review_required: { title: 'Waiting for our review', description: 'A person at AccessLobby looks at your app next. You need to do nothing. This page shows the answer; we do not send a message, so come back and look.' },
  review_rejected: { title: 'The review said no', description: 'Read why and what you can do next.', support: true },
  ready_for_operator: { title: 'Approved, and waiting to be switched on', description: 'AccessLobby switches the app on next. You need to do nothing. This page shows when it is on.' },
  activation_queued: { title: 'Being switched on', description: 'This is in the queue. Nobody can enter yet.' },
  activation_running: { title: 'Being switched on now', description: 'Refresh in a minute. Contact support if this does not change.', support: true },
  activation_attention: { title: 'Switching on did not finish', description: 'Contact support. Do not send a second request.', support: true },
};
