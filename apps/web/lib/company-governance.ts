import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { accessReviewsContract, capabilities, companyAccessNotices, delegationsContract, jobRulesContract, participantsContract, ruleRenewalsContract,
  type Capability, type Load } from './company-access';

/** Reviews (AREV-001), job rules and jobs (JOB-001), guests and suppliers (GUEST-001)
 * and administrators' view of lending (DLG-001). Same rules as company-access.ts:
 * every answer is checked against its contract, and nothing unexpected reads as "none". */
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 120): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const id = (value: unknown): value is string => adminUuid(value);
const isCapability = (value: unknown): value is Capability => typeof value === 'string' && (capabilities as readonly string[]).includes(value);

export type ReviewSummary = { id: string; title: string; onMissed: 'keep' | 'end'; dueAt: string; state: 'open' | 'closed'; createdAt: string; closedAt?: string;
  scheduled?: boolean; closedAutomatically?: boolean };
/** AREV-002: a review starts by itself every N days. */
export type ReviewSchedule = { id: string; title: string; everyDays: number; dueInDays: number; onMissed: 'keep' | 'end'; nextStartAt: string };
export type ReviewsPage = { reviews: ReviewSummary[]; schedule: ReviewSchedule | null };
export type ReviewItem = { assignmentId: string; personId: string; capability: Capability; sourceKind: string; expiresAt: string; stillOpen: boolean;
  decision: 'keep' | 'end' | null; missed: boolean; decidedBy?: string };
export type ReviewDetail = { review: ReviewSummary & { itemCount: number; decided: number }; items: ReviewItem[] };

function summary(value: unknown): ReviewSummary | null {
  if (!record(value) || !id(value.id) || !text(value.title, 100) || (value.onMissed !== 'keep' && value.onMissed !== 'end') || !instant(value.dueAt) ||
      (value.state !== 'open' && value.state !== 'closed') || !instant(value.createdAt) || (value.closedAt !== undefined && !instant(value.closedAt))) return null;
  if ((value.scheduled !== undefined && typeof value.scheduled !== 'boolean') ||
      (value.closedAutomatically !== undefined && typeof value.closedAutomatically !== 'boolean')) return null;
  return { id: value.id.toLowerCase(), title: value.title, onMissed: value.onMissed, dueAt: value.dueAt, state: value.state, createdAt: value.createdAt,
    ...(value.closedAt ? { closedAt: value.closedAt as string } : {}), ...(value.scheduled ? { scheduled: true } : {}),
    ...(value.closedAutomatically ? { closedAutomatically: true } : {}) };
}
function schedule(value: unknown): ReviewSchedule | null {
  if (!record(value) || !id(value.id) || !text(value.title, 100) || !Number.isInteger(value.everyDays) || (value.everyDays as number) < 30 ||
      (value.everyDays as number) > 365 || !Number.isInteger(value.dueInDays) || (value.dueInDays as number) < 1 || (value.dueInDays as number) > 90 ||
      (value.onMissed !== 'keep' && value.onMissed !== 'end') || !instant(value.nextStartAt)) return null;
  return { id: value.id.toLowerCase(), title: value.title, everyDays: value.everyDays as number, dueInDays: value.dueInDays as number,
    onMissed: value.onMissed, nextStartAt: value.nextStartAt };
}
export function parseReviewsPage(value: unknown, installationId: string): ReviewsPage | null {
  const reviews = parseReviews(value, installationId);
  if (!reviews || !record(value) || !(value.schedule === null || value.schedule === undefined || record(value.schedule))) return null;
  const plan = value.schedule ? schedule(value.schedule) : null;
  if (value.schedule && !plan) return null;
  return { reviews, schedule: plan };
}
export function parseReviews(value: unknown, installationId: string): ReviewSummary[] | null {
  if (!record(value) || value.contract !== accessReviewsContract || value.installationId !== installationId.toLowerCase() ||
      !Array.isArray(value.reviews) || value.reviews.length > 20) return null;
  const rows = value.reviews.map(summary);
  return rows.every(Boolean) ? rows as ReviewSummary[] : null;
}
export function parseReviewDetail(value: unknown, installationId: string, reviewId: string): ReviewDetail | null {
  if (!record(value) || value.contract !== accessReviewsContract || value.installationId !== installationId.toLowerCase() || !record(value.review) ||
      !Array.isArray(value.items) || value.items.length > 2000) return null;
  const head = summary(value.review);
  if (!head || head.id !== reviewId.toLowerCase() || !Number.isInteger(value.review.itemCount) || !Number.isInteger(value.review.decided)) return null;
  const items: ReviewItem[] = [];
  for (const item of value.items) {
    if (!record(item) || !id(item.assignmentId) || !id(item.personId) || !isCapability(item.capability) || !text(item.sourceKind, 20) ||
        !instant(item.expiresAt) || typeof item.stillOpen !== 'boolean' || !(item.decision === null || item.decision === 'keep' || item.decision === 'end') ||
        typeof item.missed !== 'boolean' || (item.decidedBy !== undefined && item.decidedBy !== null && !id(item.decidedBy))) return null;
    items.push({ assignmentId: item.assignmentId.toLowerCase(), personId: item.personId.toLowerCase(), capability: item.capability, sourceKind: item.sourceKind,
      expiresAt: item.expiresAt, stillOpen: item.stillOpen, decision: item.decision, missed: item.missed,
      ...(typeof item.decidedBy === 'string' ? { decidedBy: item.decidedBy.toLowerCase() } : {}) });
  }
  return { review: { ...head, itemCount: value.review.itemCount as number, decided: value.review.decided as number }, items };
}

export type JobRule = { id: string; job: string; groupId: string; capabilities: Capability[]; days: number; members: number;
  renews: boolean; endingSoon: number; firstEnd: string | null };
export function parseJobRules(value: unknown, installationId: string): JobRule[] | null {
  if (!record(value) || value.contract !== jobRulesContract || value.installationId !== installationId.toLowerCase() || !Array.isArray(value.rules) ||
      value.rules.length > 200) return null;
  const rules: JobRule[] = [];
  for (const item of value.rules) {
    if (!record(item) || !id(item.id) || !text(item.job, 60) || !id(item.groupId) || !Array.isArray(item.capabilities) || !item.capabilities.every(isCapability) ||
        !Number.isInteger(item.days) || !Number.isInteger(item.members) || typeof item.renews !== 'boolean' || !Number.isInteger(item.endingSoon) ||
        !(item.firstEnd === null || instant(item.firstEnd))) return null;
    rules.push({ id: item.id.toLowerCase(), job: item.job, groupId: item.groupId.toLowerCase(), capabilities: item.capabilities as Capability[],
      days: item.days as number, members: item.members as number, renews: item.renews, endingSoon: item.endingSoon as number,
      firstEnd: item.firstEnd as string | null });
  }
  return rules;
}

export type MemberJob = { personId: string; job: string; since: string };
/** asOf goes back with a job form, so a newer job is not overwritten. */
export type MemberJobs = { asOf: string; jobs: MemberJob[] };
export function parseMemberJobs(value: unknown, organizationId: string): MemberJobs | null {
  if (!record(value) || value.contract !== jobRulesContract || value.organizationId !== organizationId.toLowerCase() || !instant(value.asOf) ||
      !Array.isArray(value.jobs) || value.jobs.length > 500) return null;
  const jobs: MemberJob[] = [];
  for (const item of value.jobs) {
    if (!record(item) || !id(item.personId) || !text(item.job, 60) || !instant(item.since)) return null;
    jobs.push({ personId: item.personId.toLowerCase(), job: item.job, since: item.since });
  }
  return { asOf: value.asOf, jobs };
}

export type Participant = { personId: string; kind: 'guest' | 'supplier'; supplierName?: string; sponsorPersonId: string; endsAt: string; ended: boolean };
export function parseParticipants(value: unknown, organizationId: string): Participant[] | null {
  if (!record(value) || value.contract !== participantsContract || value.organizationId !== organizationId.toLowerCase() ||
      !Array.isArray(value.participants) || value.participants.length > 500) return null;
  const rows: Participant[] = [];
  for (const item of value.participants) {
    if (!record(item) || !id(item.personId) || (item.kind !== 'guest' && item.kind !== 'supplier') ||
        (item.kind === 'supplier' ? !text(item.supplierName, 100) : item.supplierName !== undefined) || !id(item.sponsorPersonId) ||
        !instant(item.endsAt) || typeof item.ended !== 'boolean') return null;
    rows.push({ personId: item.personId.toLowerCase(), kind: item.kind, ...(item.kind === 'supplier' ? { supplierName: item.supplierName as string } : {}),
      sponsorPersonId: item.sponsorPersonId.toLowerCase(), endsAt: item.endsAt, ended: item.ended });
  }
  return rows;
}

export type Delegation = { id: string; delegatorPersonId: string; delegatePersonId: string; capability: Capability; startsAt: string; endsAt: string; note?: string };
export function parseDelegations(value: unknown, installationId: string): Delegation[] | null {
  if (!record(value) || value.contract !== delegationsContract || value.installationId !== installationId.toLowerCase() ||
      !Array.isArray(value.delegations) || value.delegations.length > 200) return null;
  const rows: Delegation[] = [];
  for (const item of value.delegations) {
    if (!record(item) || !id(item.id) || !id(item.delegatorPersonId) || !id(item.delegatePersonId) || !isCapability(item.capability) ||
        !instant(item.startsAt) || !instant(item.endsAt) || (item.note !== undefined && !text(item.note, 200))) return null;
    rows.push({ id: item.id.toLowerCase(), delegatorPersonId: item.delegatorPersonId.toLowerCase(), delegatePersonId: item.delegatePersonId.toLowerCase(),
      capability: item.capability, startsAt: item.startsAt, endsAt: item.endsAt, ...(item.note ? { note: item.note as string } : {}) });
  }
  return rows;
}

type Fetcher = (path: string) => Promise<Response>;
async function read<T>(path: string, parse: (value: unknown) => T | null, fetcher: Fetcher): Promise<Load<T>> {
  try {
    const response = await fetcher(path);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 404 || response.status === 403) return { state: 'not-found' };
    if (response.status !== 200) return { state: 'unavailable' };
    const data = parse(await response.json());
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch (error) {
    return error instanceof Error && error.message === 'signed_out' ? { state: 'signed-out' } : { state: 'unavailable' };
  }
}
const base = (installationId: string) => `/v1/organization-installations/${installationId.toLowerCase()}`;
export const loadReviews = (installationId: string, fetcher: Fetcher) =>
  read(`${base(installationId)}/access-reviews`, value => parseReviewsPage(value, installationId), fetcher);
export const loadReviewDetail = (installationId: string, reviewId: string, fetcher: Fetcher) =>
  read(`${base(installationId)}/access-reviews/${reviewId.toLowerCase()}`, value => parseReviewDetail(value, installationId, reviewId), fetcher);
export const loadJobRules = (installationId: string, fetcher: Fetcher) =>
  read(`${base(installationId)}/job-rules`, value => parseJobRules(value, installationId), fetcher);
export const loadDelegations = (installationId: string, fetcher: Fetcher) =>
  read(`${base(installationId)}/delegations`, value => parseDelegations(value, installationId), fetcher);
export const loadMemberJobs = (organizationId: string, fetcher: Fetcher) =>
  read(`/v1/organizations/${organizationId.toLowerCase()}/member-jobs`, value => parseMemberJobs(value, organizationId), fetcher);
export const loadParticipants = (organizationId: string, fetcher: Fetcher) =>
  read(`/v1/organizations/${organizationId.toLowerCase()}/participants`, value => parseParticipants(value, organizationId), fetcher);

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const failure = (body: string, status: number) => new Response(body, { status, headers });
const redirect = (path: string, expectedOrigin: string) => new Response(null,
  { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });
type Api = (path: string, init?: { method?: string; body?: object }) => Promise<Response>;
type Dependencies = { hasSession: () => Promise<boolean>; api: Api };
const exactFields = (form: URLSearchParams, required: string[], optional: string[] = [], repeated: string[] = []) =>
  required.every(key => form.getAll(key).length === 1) && optional.every(key => form.getAll(key).length <= 1) &&
  repeated.every(key => form.getAll(key).length <= capabilities.length) &&
  Array.from(form.keys()).every(key => required.includes(key) || optional.includes(key) || repeated.includes(key));
const days = (value: string | null, max: number) => value && /^[0-9]{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= max ? Number(value) : null;

async function forward(api: Api, path: string, body: object | undefined, contract: string, success: (result: Record<string, unknown>) => string | null) {
  try {
    const response = await api(path, { method: 'POST', ...(body ? { body } : {}) });
    if (response.status === 401) return { signedOut: true as const };
    const result: unknown = await response.json().catch(() => null);
    if (response.ok && record(result) && result.contract === contract) return { notice: success(result) ?? 'unavailable' };
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (!response.ok && Object.hasOwn(companyAccessNotices, code)) return { notice: code };
    if (response.status === 400) return { notice: 'invalid' };
  } catch (error) {
    if (error instanceof Error && error.message === 'signed_out') return { signedOut: true as const };
  }
  return { notice: 'unavailable' };
}
async function begin(request: Request, expectedOrigin: string, page: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return failure('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return failure('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return failure('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  return null;
}

/** /organizations/[id]/apps/[installationId]/governance: reviews, job rules, and ending a colleague's lending. */
export async function handleGovernanceAction(request: Request, expectedOrigin: string, organizationId: string, installationId: string, dependencies: Dependencies) {
  if (!adminUuid(organizationId) || !adminUuid(installationId)) return failure('App unavailable', 404);
  const inst = installationId.toLowerCase(), page = `/organizations/${organizationId.toLowerCase()}/apps/${inst}`, api = base(inst);
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  if (!form) return failure('Invalid request', 400);
  const intent = form.get('intent');
  let result: Awaited<ReturnType<typeof forward>>, back = page;
  if (intent === 'start-review' && exactFields(form, ['intent', 'title', 'dueInDays', 'onMissed'])) {
    const title = form.get('title')!.trim(), due = days(form.get('dueInDays'), 90), onMissed = form.get('onMissed');
    if (title.length < 2 || title.length > 100 || !due || (onMissed !== 'keep' && onMissed !== 'end')) return redirect(`${page}/reviews?notice=invalid`, expectedOrigin);
    result = await forward(dependencies.api, `${api}/access-reviews`, { title, dueInDays: due, onMissed }, accessReviewsContract,
      value => { const review = record(value.review) ? value.review : null; if (review && id(review.id)) back = `${page}/reviews?review=${review.id.toLowerCase()}`; return review ? 'review_started' : null; });
    if (back === page) back = `${page}/reviews`;
  } else if (intent === 'review-item' && exactFields(form, ['intent', 'reviewId', 'assignmentId', 'decision']) && adminUuid(form.get('reviewId')) &&
      adminUuid(form.get('assignmentId')) && ['keep', 'end'].includes(form.get('decision')!)) {
    const reviewId = form.get('reviewId')!.toLowerCase(), decision = form.get('decision')!;
    back = `${page}/reviews?review=${reviewId}`;
    result = await forward(dependencies.api, `${api}/access-reviews/${reviewId}/items/${form.get('assignmentId')!.toLowerCase()}/decision`, { decision },
      accessReviewsContract, value => record(value.review) && value.review.id === reviewId ? (decision === 'keep' ? 'review_item_kept' : 'review_item_ended') : null);
  } else if (intent === 'close-review' && exactFields(form, ['intent', 'reviewId']) && adminUuid(form.get('reviewId'))) {
    const reviewId = form.get('reviewId')!.toLowerCase();
    back = `${page}/reviews?review=${reviewId}`;
    result = await forward(dependencies.api, `${api}/access-reviews/${reviewId}/close`, undefined, accessReviewsContract,
      value => record(value.review) && value.review.id === reviewId && value.review.state === 'closed' ? 'review_closed' : null);
  } else if (intent === 'set-schedule' && exactFields(form, ['intent', 'title', 'everyDays', 'dueInDays', 'onMissed'])) {
    const title = form.get('title')!.trim(), every = days(form.get('everyDays'), 365), due = days(form.get('dueInDays'), 90), onMissed = form.get('onMissed');
    back = `${page}/reviews`;
    if (title.length < 2 || title.length > 100 || !every || every < 30 || !due || due >= every || (onMissed !== 'keep' && onMissed !== 'end')) {
      return redirect(`${back}?notice=invalid`, expectedOrigin);
    }
    result = await forward(dependencies.api, `${api}/access-review-schedule`, { title, everyDays: every, dueInDays: due, onMissed }, accessReviewsContract,
      value => record(value.schedule) ? 'schedule_set' : null);
  } else if (intent === 'end-schedule' && exactFields(form, ['intent'])) {
    back = `${page}/reviews`;
    result = await forward(dependencies.api, `${api}/access-review-schedule/end`, undefined, accessReviewsContract,
      value => value.schedule === null ? 'schedule_ended' : null);
  } else if (intent === 'add-rule' && exactFields(form, ['intent', 'job', 'groupId', 'days'], ['renews'], ['capability']) && adminUuid(form.get('groupId'))) {
    const job = form.get('job')!.trim(), length = days(form.get('days'), 400), picked = form.getAll('capability'), renews = form.get('renews');
    if (job.length < 2 || job.length > 60 || !length || !picked.every(isCapability) || new Set(picked).size !== picked.length ||
        (renews !== null && renews !== 'yes')) {
      return redirect(`${page}/rules?notice=invalid`, expectedOrigin);
    }
    back = `${page}/rules`;
    result = await forward(dependencies.api, `${api}/job-rules`, { job, groupId: form.get('groupId')!.toLowerCase(), capabilities: picked, days: length,
      renews: renews === 'yes' },
      jobRulesContract, value => record(value.rule) || value.changed === true ? 'rule_added' : null);
  } else if (intent === 'renew-rule' && exactFields(form, ['intent', 'ruleId']) && adminUuid(form.get('ruleId'))) {
    // RENEW-001: what the rule gives lasts its days from today.
    const ruleId = form.get('ruleId')!.toLowerCase();
    result = await forward(dependencies.api, `${api}/job-rules/${ruleId}/renew`, undefined, ruleRenewalsContract,
      value => value.ruleId === ruleId ? (value.changed === true ? 'rule_renewed' : 'rule_nothing_to_renew') : null);
    back = `${page}/rules`;
  } else if (intent === 'retire-rule' && exactFields(form, ['intent', 'ruleId']) && adminUuid(form.get('ruleId'))) {
    const ruleId = form.get('ruleId')!.toLowerCase();
    result = await forward(dependencies.api, `${api}/job-rules/${ruleId}/retire`, undefined, jobRulesContract, value => value.id === ruleId || (record(value.rule) && value.rule.id === ruleId) ? 'rule_retired' : null);
    back = `${page}/rules`;
  } else if (intent === 'end-delegation' && exactFields(form, ['intent', 'delegationId']) && adminUuid(form.get('delegationId'))) {
    const delegationId = form.get('delegationId')!.toLowerCase();
    result = await forward(dependencies.api, `${api}/delegations/${delegationId}/end`, undefined, delegationsContract,
      value => value.id === delegationId ? 'lend_ended' : null);
  } else return failure('Invalid request', 400);
  if ('signedOut' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${back}${back.includes('?') ? '&' : '?'}notice=${encodeURIComponent(result.notice)}`, expectedOrigin);
}

/** /organizations/[id]/apps/people/action: set a member's job, or make them a guest, a supplier or a member again. */
export async function handlePeopleAction(request: Request, expectedOrigin: string, organizationId: string, dependencies: Dependencies) {
  if (!adminUuid(organizationId)) return failure('Organization unavailable', 404);
  const org = organizationId.toLowerCase(), page = `/organizations/${org}/apps/people`;
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  if (!form) return failure('Invalid request', 400);
  const intent = form.get('intent'), personId = form.get('personId')?.trim().toLowerCase();
  if (!adminUuid(personId)) return redirect(`${page}?notice=member_not_found`, expectedOrigin);
  const path = `/v1/organizations/${org}/members/${personId}`;
  let result: Awaited<ReturnType<typeof forward>>;
  if (intent === 'job' && exactFields(form, ['intent', 'personId', 'job', 'seenAt'])) {
    const job = form.get('job')!.trim();
    const seenAt = form.get('seenAt')!;
    if (!instant(seenAt)) return failure('Invalid request', 400);
    if (job.length === 1 || job.length > 60) return redirect(`${page}?notice=invalid#jobs`, expectedOrigin);
    result = await forward(dependencies.api, `${path}/job`, { job: job || null, seenAt }, jobRulesContract,
      value => value.personId === personId ? (job ? 'job_set' : 'job_cleared') : null);
  } else if (intent === 'participation' && exactFields(form, ['intent', 'personId', 'kind'], ['supplierName', 'sponsorPersonId', 'endsOn'])) {
    const kind = form.get('kind');
    if (kind === 'member') {
      result = await forward(dependencies.api, `${path}/participation`, { kind: 'member' }, participantsContract,
        value => value.personId === personId ? 'participation_cleared' : null);
    } else {
      const sponsor = form.get('sponsorPersonId')?.trim().toLowerCase(), endsOn = form.get('endsOn') ?? '', supplier = form.get('supplierName')?.trim() ?? '';
      const endsAt = /^\d{4}-\d{2}-\d{2}$/.test(endsOn) ? Date.parse(`${endsOn}T23:59:00Z`) : NaN;
      if ((kind !== 'guest' && kind !== 'supplier') || !adminUuid(sponsor) || !Number.isFinite(endsAt) || (kind === 'supplier' && (supplier.length < 2 || supplier.length > 100))) {
        return redirect(`${page}?notice=invalid#guests`, expectedOrigin);
      }
      result = await forward(dependencies.api, `${path}/participation`, { kind, sponsorPersonId: sponsor, endsAt: new Date(endsAt).toISOString(),
        ...(kind === 'supplier' ? { supplierName: supplier } : {}) }, participantsContract,
      value => value.personId === personId && record(value.participation) ? 'participation_set' : null);
    }
  } else return failure('Invalid request', 400);
  if ('signedOut' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?notice=${encodeURIComponent(result.notice)}`, expectedOrigin);
}
