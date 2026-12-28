import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** Company access screens (INST-001, ASSIGN-001, AREQ-001): an organization's
 * apps, a member's own access and requests, and the administrators' page for
 * one app. Every read is parsed against its contract; anything unexpected is
 * shown as "could not be checked", never as "none". */
export const companyAppsContract = 'accesslobby.company-apps.v0.1';
export const assignmentsContract = 'accesslobby.organization-assignments.v0.1';
export const accessRequestsContract = 'accesslobby.access-requests.v0.1';
export const installationsContract = 'accesslobby.organization-installations.v0.1';
export const delegationsContract = 'accesslobby.delegations.v0.1';
export const accessReviewsContract = 'accesslobby.access-reviews.v0.1';
export const jobRulesContract = 'accesslobby.job-rules.v0.1';
export const ruleRenewalsContract = 'accesslobby.rule-renewals.v0.1';
export const participantsContract = 'accesslobby.external-participants.v0.1';

export const capabilities = ['finance', 'sales.read', 'project.read', 'studio.read', 'studio.write', 'studio.publish'] as const;
export type Capability = typeof capabilities[number];
export const capabilityLabels: Record<Capability, string> = {
  finance: 'Finance', 'sales.read': 'See sales', 'project.read': 'See projects',
  'studio.read': 'View the studio', 'studio.write': 'Edit in the studio', 'studio.publish': 'Publish from the studio',
};
export const sourceLabels = { direct: 'Given directly', group: 'Through a group', delegated: 'Lent by a colleague' } as const;
const isCapability = (value: unknown): value is Capability => typeof value === 'string' && (capabilities as readonly string[]).includes(value);

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 120): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x08\x0b-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const revision = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value);
const id = (value: unknown): value is string => adminUuid(value);

export type CompanyInstallation = { id: string; applicationName: string; clientId: string; publisherName: string; state: 'offered' | 'confirmed';
  revision?: string; workspaceBindingRef?: string | null; expiresAt?: string };
export type MyAccess = { installationId: string; capability: Capability; sourceKind: keyof typeof sourceLabels; expiresAt: string };
export type MyRequest = { id: string; installationId: string; capability: Capability; reason: string; days: number;
  state: 'requested' | 'approved' | 'declined' | 'cancelled' | 'expired'; requestedAt: string; decidedAt?: string; note?: string };
export type MyDelegation = { id: string; installationId: string; capability: Capability; direction: 'given' | 'received'; otherPersonId: string;
  startsAt: string; endsAt: string };
export type CompanyAppsPage = { organizationId: string; organizationName: string; viewerRole: string; canManage: boolean;
  installations: CompanyInstallation[]; myAccess: MyAccess[]; myRequests: MyRequest[]; myDelegations: MyDelegation[] };

const requestStates = ['requested', 'approved', 'declined', 'cancelled', 'expired'] as const;

export function parseCompanyApps(value: unknown, organizationId: string): CompanyAppsPage | null {
  if (!record(value) || value.contract !== companyAppsContract || value.organizationId !== organizationId.toLowerCase() ||
      !text(value.organizationName) || !['owner', 'administrator', 'member'].includes(value.viewerRole as string) ||
      typeof value.canManage !== 'boolean' || !Array.isArray(value.installations) || value.installations.length > 100 ||
      !Array.isArray(value.myAccess) || value.myAccess.length > 600 || !Array.isArray(value.myRequests) || value.myRequests.length > 50 ||
      !Array.isArray(value.myDelegations) || value.myDelegations.length > 50) return null;
  const installations: CompanyInstallation[] = [];
  for (const item of value.installations) {
    if (!record(item) || !id(item.id) || !text(item.applicationName) || typeof item.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(item.clientId) ||
        !text(item.publisherName) || (item.state !== 'offered' && item.state !== 'confirmed')) return null;
    if (value.canManage && (!revision(item.revision) || !(item.workspaceBindingRef === null || text(item.workspaceBindingRef, 100)))) return null;
    if (item.state === 'offered' && !instant(item.expiresAt)) return null;
    installations.push({ id: item.id.toLowerCase(), applicationName: item.applicationName, clientId: item.clientId, publisherName: item.publisherName,
      state: item.state, ...(value.canManage ? { revision: item.revision as string, workspaceBindingRef: item.workspaceBindingRef as string | null } : {}),
      ...(item.state === 'offered' ? { expiresAt: item.expiresAt as string } : {}) });
  }
  const known = new Set(installations.map(item => item.id));
  const myAccess: MyAccess[] = [];
  for (const item of value.myAccess) {
    if (!record(item) || !id(item.installationId) || !known.has(item.installationId.toLowerCase()) || !isCapability(item.capability) ||
        !Object.hasOwn(sourceLabels, item.sourceKind as string) || !instant(item.expiresAt)) return null;
    myAccess.push({ installationId: item.installationId.toLowerCase(), capability: item.capability,
      sourceKind: item.sourceKind as keyof typeof sourceLabels, expiresAt: item.expiresAt });
  }
  const myRequests: MyRequest[] = [];
  for (const item of value.myRequests) {
    if (!record(item) || !id(item.id) || !id(item.installationId) || !isCapability(item.capability) || !text(item.reason, 500) ||
        !Number.isInteger(item.days) || !requestStates.includes(item.state as MyRequest['state']) || !instant(item.requestedAt) ||
        (item.decidedAt !== undefined && !instant(item.decidedAt)) || (item.note !== undefined && !text(item.note, 500))) return null;
    myRequests.push({ id: item.id.toLowerCase(), installationId: item.installationId.toLowerCase(), capability: item.capability, reason: item.reason,
      days: item.days as number, state: item.state as MyRequest['state'], requestedAt: item.requestedAt,
      ...(item.decidedAt ? { decidedAt: item.decidedAt as string } : {}), ...(item.note ? { note: item.note as string } : {}) });
  }
  const myDelegations: MyDelegation[] = [];
  for (const item of value.myDelegations) {
    if (!record(item) || !id(item.id) || !id(item.installationId) || !isCapability(item.capability) ||
        (item.direction !== 'given' && item.direction !== 'received') || !id(item.otherPersonId) || !instant(item.startsAt) || !instant(item.endsAt)) return null;
    myDelegations.push({ id: item.id.toLowerCase(), installationId: item.installationId.toLowerCase(), capability: item.capability, direction: item.direction,
      otherPersonId: item.otherPersonId.toLowerCase(), startsAt: item.startsAt, endsAt: item.endsAt });
  }
  return { organizationId: value.organizationId as string, organizationName: value.organizationName, viewerRole: value.viewerRole as string,
    canManage: value.canManage, installations, myAccess, myRequests, myDelegations };
}

export type Assignment = { id: string; termId: string; personId: string; capability: Capability; sourceKind: 'direct' | 'group';
  groupId: string | null; startsAt: string; expiresAt: string; expired: boolean };
export type AssignmentGroup = { id: string; label: string; revision: string; termIds: string[]; followsUnit: boolean };
export type InstallationAccess = { installationId: string; authorityRevision: string; groups: AssignmentGroup[]; assignments: Assignment[] };

export function parseInstallationAccess(value: unknown, installationId: string): InstallationAccess | null {
  if (!record(value) || value.contract !== assignmentsContract || value.installationId !== installationId.toLowerCase() ||
      !revision(value.authorityRevision) || !Array.isArray(value.groups) || value.groups.length > 100 ||
      !Array.isArray(value.assignments) || value.assignments.length > 500) return null;
  const groups: AssignmentGroup[] = [];
  for (const item of value.groups) {
    if (!record(item) || !id(item.id) || !text(item.label, 70) || !revision(item.revision) || !Array.isArray(item.termIds) || !item.termIds.every(id)) return null;
    groups.push({ id: item.id.toLowerCase(), label: item.label, revision: item.revision, termIds: (item.termIds as string[]).map(t => t.toLowerCase()),
      followsUnit: item.followsUnit === true });
  }
  const assignments: Assignment[] = [];
  for (const item of value.assignments) {
    if (!record(item) || !id(item.id) || !id(item.termId) || !id(item.personId) || !isCapability(item.capability) ||
        (item.sourceKind !== 'direct' && item.sourceKind !== 'group') || !(item.groupId === null || id(item.groupId)) ||
        !instant(item.startsAt) || !instant(item.expiresAt) || typeof item.expired !== 'boolean') return null;
    assignments.push({ id: item.id.toLowerCase(), termId: item.termId.toLowerCase(), personId: item.personId.toLowerCase(), capability: item.capability,
      sourceKind: item.sourceKind, groupId: item.groupId === null ? null : (item.groupId as string).toLowerCase(),
      startsAt: item.startsAt, expiresAt: item.expiresAt, expired: item.expired });
  }
  return { installationId: installationId.toLowerCase(), authorityRevision: value.authorityRevision, groups, assignments };
}

export type AccessRequest = { id: string; termId: string; personId: string; capability: Capability; reason: string; days: number;
  state: MyRequest['state']; requestedAt: string; expiresAt: string; decidedBy?: string; decidedAt?: string; note?: string };
export function parseAccessRequests(value: unknown, installationId: string): { canDecide: boolean; requests: AccessRequest[] } | null {
  if (!record(value) || value.contract !== accessRequestsContract || value.installationId !== installationId.toLowerCase() ||
      typeof value.canDecide !== 'boolean' || !Array.isArray(value.requests) || value.requests.length > 100) return null;
  const requests: AccessRequest[] = [];
  for (const item of value.requests) {
    if (!record(item) || !id(item.id) || !id(item.termId) || !id(item.personId) || !isCapability(item.capability) || !text(item.reason, 500) ||
        !Number.isInteger(item.days) || !requestStates.includes(item.state as MyRequest['state']) || !instant(item.requestedAt) ||
        !instant(item.expiresAt) || (item.decidedAt !== undefined && (!instant(item.decidedAt) || !id(item.decidedBy))) ||
        (item.note !== undefined && !text(item.note, 500))) return null;
    requests.push({ id: item.id.toLowerCase(), termId: item.termId.toLowerCase(), personId: item.personId.toLowerCase(), capability: item.capability,
      reason: item.reason, days: item.days as number, state: item.state as MyRequest['state'], requestedAt: item.requestedAt, expiresAt: item.expiresAt,
      ...(item.decidedAt ? { decidedBy: (item.decidedBy as string).toLowerCase(), decidedAt: item.decidedAt as string } : {}),
      ...(item.note ? { note: item.note as string } : {}) });
  }
  return { canDecide: value.canDecide, requests };
}

export type Load<T> = { state: 'ready'; data: T } | { state: 'signed-out' | 'not-found' | 'unavailable' };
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
export const loadCompanyApps = (organizationId: string, fetcher: Fetcher) =>
  read(`/v1/organizations/${organizationId.toLowerCase()}/company-apps`, value => parseCompanyApps(value, organizationId), fetcher);
export const loadInstallationAccess = (installationId: string, fetcher: Fetcher) =>
  read(`/v1/organization-installations/${installationId.toLowerCase()}/assignments`, value => parseInstallationAccess(value, installationId), fetcher);
export const loadAccessRequests = (installationId: string, fetcher: Fetcher) =>
  read(`/v1/organization-installations/${installationId.toLowerCase()}/access-requests`, value => parseAccessRequests(value, installationId), fetcher);

export const companyAccessNotices: Record<string, string> = {
  confirmed: 'Confirmed. People in this organization can now be given access to the app.',
  declined_offer: 'Declined. The app was not added.',
  requested: 'Request sent. An owner or administrator can approve it for 14 days.',
  request_cancelled: 'Request withdrawn.',
  approved: 'Approved. The person can use it now, for the days they asked for.',
  declined: 'Declined. Nothing changed for the person.',
  given: 'Access given. It lasts until the date shown.',
  ended: 'Access ended. The app is told straight away.',
  group_created: 'Group created. Add people to it, then give the group’s members access.',
  group_changed: 'Group updated.',
  invalid_access_request: 'Choose what you need, say why in a few words, and how many days (1 to 400).',
  access_request_pending: 'You already asked for this. Wait for a decision or withdraw that request first.',
  capability_already_assigned: 'This person already has this access.',
  too_many_access_requests: 'You have 20 requests waiting. Withdraw some before asking again.',
  own_access_request: 'You can’t approve your own request. Another owner or administrator needs to decide.',
  access_request_closed: 'This request is no longer open. It may have expired, been withdrawn, or been decided by someone else.',
  access_request_not_found: 'This request is no longer available.',
  term_not_current: 'This person is no longer a member, so nothing can be given to them here.',
  term_not_found: 'No current member has that AccessLobby ID. Check the ID on the Members page.',
  stale_authority: 'Someone changed access to this app while you were looking. Nothing was saved. Check the list again, then retry.',
  stale_installation: 'This app changed while you were looking. Nothing was saved. Check it again, then retry.',
  stale_group: 'This group changed while you were looking. Nothing was saved. Check it again, then retry.',
  assignment_exists: 'This person already has this access given directly.',
  group_label_taken: 'A group with this name already exists for this app.',
  not_in_group: 'This person is not in that group.',
  installation_closed: 'This offer is no longer open.',
  managers_required: 'Your organization has too few owners and administrators, and the time to name more has passed. Name them on its People page, then try again.',
  workspace_already_bound: 'That workspace reference is already linked to another organization. Check it with the app’s team.',
  group_follows_unit: 'This group follows a branch, department or team. Change who is in that instead.',
  lent: 'Lent. They can use it from the start date until it ends, while you still have it yourself.',
  lend_ended: 'Ended. They can no longer use what you lent.',
  invalid_delegation: 'Choose a colleague’s AccessLobby ID, what to lend, and up to 30 days, starting within 90 days.',
  capability_not_held: 'You can only lend what you have yourself, given directly or through a group.',
  delegate_not_found: 'That person is not a current member of this organization.',
  too_many_delegations: 'You already lend 3 things. End one before lending more.',
  delegation_not_found: 'This is no longer available.',
  review_started: 'Review started. Keep or end each line before the due date.',
  review_item_kept: 'Kept.', review_item_ended: 'Ended. The app is told straight away.',
  review_closed: 'Review closed.',
  schedule_set: 'Regular reviews are on. The first one starts within a few minutes unless a review is already open.',
  schedule_ended: 'Regular reviews are off. Reviews already open carry on to their due date.',
  review_schedule_not_found: 'Regular reviews were already off.',
  access_review_open: 'A review is already open for this app. Finish or close it first.',
  access_review_incomplete: 'Some lines still need a decision, and the due date has not come yet.',
  access_review_closed: 'This review is closed.',
  own_access_review: 'You can’t review your own access. Another owner or administrator needs to decide.',
  review_item_decided: 'This line was already decided.',
  access_review_too_large: 'This app has more than 2,000 lines of access; a review this size is not supported yet.',
  rule_added: 'Rule added. Everyone with that job now has it.',
  rule_retired: 'Rule retired. What it gave has ended.',
  rule_renewed: 'Renewed. What the rule gives now lasts its days from today.',
  rule_nothing_to_renew: 'Nothing to renew: everything this rule gives already lasts at least its days from today.',
  job_rule_exists: 'This job already has a rule for that group.',
  job_rule_not_found: 'This rule is no longer available.',
  job_rule_too_large: 'More than 500 people have this job; a rule that size is not supported yet.',
  group_not_found: 'That group is no longer available.',
  job_set: 'Job saved. Rules for that job apply now.',
  stale_member_job: 'This person’s job was changed after you opened the page, so your change was not saved. Check their current job below, then try again.',
  job_cleared: 'Job cleared. What job rules gave has ended.',
  participation_set: 'Saved. Their access stops at the end date unless you extend it.',
  participation_cleared: 'Saved. They are an ordinary member again.',
  sponsor_not_eligible: 'The sponsor must be another current owner or administrator.',
  participant_has_admin_role: 'Owners and administrators can’t be guests or suppliers. Change their role first.',
  member_not_found: 'No current member has that AccessLobby ID.',
  organization_not_found: 'Only the organization’s owners and administrators can do this.',
  invalid: 'Check the details and try again.',
  installation_not_found: 'This app is no longer available to this organization.',
  unavailable: 'The result could not be confirmed. Reload the page to see the current state before trying again.',
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const failure = (body: string, status: number) => new Response(body, { status, headers });
const redirect = (path: string, expectedOrigin: string) => new Response(null,
  { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });
type Api = (path: string, init?: { method?: string; body?: object }) => Promise<Response>;
type Dependencies = { hasSession: () => Promise<boolean>; api: Api };

function exactFields(form: URLSearchParams, required: string[], optional: string[] = []) {
  return required.every(key => form.getAll(key).length === 1) && optional.every(key => form.getAll(key).length <= 1) &&
    Array.from(form.keys()).every(key => required.includes(key) || optional.includes(key));
}

/** One API call; success is bound to the contract the call answers with. */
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
const days = (value: string | null) => value && /^[0-9]{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 400 ? Number(value) : null;

/** /organizations/[id]/apps/action: a member asks or withdraws; managers confirm or decline an offer. */
export async function handleCompanyAppsAction(request: Request, expectedOrigin: string, organizationId: string, dependencies: Dependencies) {
  if (!adminUuid(organizationId)) return failure('Organization unavailable', 404);
  const org = organizationId.toLowerCase(), page = `/organizations/${org}/apps`;
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  if (!form) return failure('Invalid request', 400);
  const intent = form.get('intent'), installationId = form.get('installationId');
  let result: Awaited<ReturnType<typeof forward>>;
  if (intent === 'request' && exactFields(form, ['intent', 'installationId', 'capability', 'reason', 'days']) && adminUuid(installationId)) {
    const capability = form.get('capability'), reason = form.get('reason')!.trim(), wanted = days(form.get('days'));
    if (!isCapability(capability) || reason.length < 3 || reason.length > 500 || !wanted) {
      return redirect(`${page}?notice=invalid_access_request#ask`, expectedOrigin);
    }
    result = await forward(dependencies.api, `/v1/organization-installations/${installationId.toLowerCase()}/access-requests`,
      { capability, reason, days: wanted }, accessRequestsContract,
      value => record(value.request) && value.request.state === 'requested' && value.request.capability === capability ? 'requested' : null);
  } else if (intent === 'cancel' && exactFields(form, ['intent', 'installationId', 'requestId']) && adminUuid(installationId) && adminUuid(form.get('requestId'))) {
    const requestId = form.get('requestId')!.toLowerCase();
    result = await forward(dependencies.api, `/v1/organization-installations/${installationId.toLowerCase()}/access-requests/${requestId}/cancel`,
      undefined, accessRequestsContract, value => record(value.request) && value.request.id === requestId && value.request.state === 'cancelled' ? 'request_cancelled' : null);
  } else if (intent === 'lend' && exactFields(form, ['intent', 'installationId', 'personId', 'capability', 'days'], ['startsOn']) && adminUuid(installationId)) {
    const personId = form.get('personId')!.trim().toLowerCase(), capability = form.get('capability'), length = days(form.get('days'));
    const startsOn = form.get('startsOn') || null;
    const start = startsOn && /^\d{4}-\d{2}-\d{2}$/.test(startsOn) ? Date.parse(`${startsOn}T00:00:00Z`) : startsOn ? NaN : Date.now();
    if (!adminUuid(personId) || !isCapability(capability) || !length || length > 30 || !Number.isFinite(start)) return redirect(`${page}?notice=invalid_delegation#lend`, expectedOrigin);
    const startsAt = Math.max(start, Date.now() + 1000);
    result = await forward(dependencies.api, `/v1/organization-installations/${installationId.toLowerCase()}/delegations`,
      { delegatePersonId: personId, capability, ...(startsOn ? { startsAt: new Date(startsAt).toISOString() } : {}),
        endsAt: new Date(startsAt + length * 86_400_000 - 60_000).toISOString() }, delegationsContract,
      value => value.changed === true && record(value.delegation) && value.delegation.delegatePersonId === personId ? 'lent' : null);
  } else if (intent === 'end-lend' && exactFields(form, ['intent', 'installationId', 'delegationId']) && adminUuid(installationId) && adminUuid(form.get('delegationId'))) {
    const delegationId = form.get('delegationId')!.toLowerCase();
    result = await forward(dependencies.api, `/v1/organization-installations/${installationId.toLowerCase()}/delegations/${delegationId}/end`, undefined,
      delegationsContract, value => value.id === delegationId ? 'lend_ended' : null);
  } else if ((intent === 'accept' || intent === 'decline') && adminUuid(installationId) && revision(form.get('revision')) &&
      exactFields(form, intent === 'accept' ? ['intent', 'installationId', 'revision', 'workspaceBindingRef'] : ['intent', 'installationId', 'revision'])) {
    const workspace = form.get('workspaceBindingRef')?.trim();
    if (intent === 'accept' && (!workspace || !/^[A-Za-z0-9._/-]{4,100}$/.test(workspace))) return redirect(`${page}?notice=invalid#offers`, expectedOrigin);
    result = await forward(dependencies.api, `/v1/organization-installations/${installationId.toLowerCase()}/confirmation`,
      intent === 'accept' ? { decision: 'accept', expectedRevision: form.get('revision'), workspaceBindingRef: workspace }
        : { decision: 'decline', expectedRevision: form.get('revision') }, installationsContract,
      value => record(value.installation) && value.installation.state === (intent === 'accept' ? 'confirmed' : 'declined') ? (intent === 'accept' ? 'confirmed' : 'declined_offer') : null);
  } else return failure('Invalid request', 400);
  if ('signedOut' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?notice=${encodeURIComponent(result.notice)}`, expectedOrigin);
}

/** /organizations/[id]/apps/[installationId]/action: managers give or end access, decide requests and keep groups. */
export async function handleInstallationAccessAction(request: Request, expectedOrigin: string, organizationId: string, installationId: string,
  dependencies: Dependencies) {
  if (!adminUuid(organizationId) || !adminUuid(installationId)) return failure('App unavailable', 404);
  const org = organizationId.toLowerCase(), inst = installationId.toLowerCase(), page = `/organizations/${org}/apps/${inst}`;
  const base = `/v1/organization-installations/${inst}`;
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  if (!form) return failure('Invalid request', 400);
  const intent = form.get('intent');
  let result: Awaited<ReturnType<typeof forward>>;
  if (intent === 'give' && exactFields(form, ['intent', 'personId', 'capability', 'days', 'authorityRevision'], ['groupId'])) {
    const personId = form.get('personId')!.trim().toLowerCase(), capability = form.get('capability'), wanted = days(form.get('days'));
    const groupId = form.get('groupId') || null;
    if (!adminUuid(personId) || !isCapability(capability) || !wanted || !revision(form.get('authorityRevision')) || (groupId && !adminUuid(groupId))) {
      return redirect(`${page}?notice=invalid#give`, expectedOrigin);
    }
    // The person's current membership period: a separate read, so a stale ID is refused before anything is written.
    let termId: string | null = null;
    try {
      const response = await dependencies.api(`${base}/members/${personId}/term`);
      if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
      const term: unknown = await response.json().catch(() => null);
      if (response.ok && record(term) && term.contract === installationsContract && term.personId === personId && adminUuid(term.termId)) termId = term.termId.toLowerCase();
      else if (response.status === 404) return redirect(`${page}?notice=term_not_found#give`, expectedOrigin);
    } catch (error) {
      if (error instanceof Error && error.message === 'signed_out') return actionNotSavedRedirect(page, expectedOrigin);
    }
    if (!termId) return redirect(`${page}?notice=unavailable#give`, expectedOrigin);
    const expiresAt = new Date(Date.now() + wanted * 86_400_000).toISOString();
    result = await forward(dependencies.api, `${base}/assignments`, { termId, capability, expectedAuthorityRevision: form.get('authorityRevision'),
      expiresAt, source: groupId ? { kind: 'group', groupId: groupId.toLowerCase() } : { kind: 'direct' } }, assignmentsContract,
    value => value.changed === true && adminUuid(value.id) ? 'given' : null);
  } else if (intent === 'end' && exactFields(form, ['intent', 'assignmentId', 'authorityRevision']) && adminUuid(form.get('assignmentId')) &&
      revision(form.get('authorityRevision'))) {
    const assignmentId = form.get('assignmentId')!.toLowerCase();
    result = await forward(dependencies.api, `${base}/assignments/${assignmentId}/end`, { expectedAuthorityRevision: form.get('authorityRevision') },
      assignmentsContract, value => value.id === assignmentId ? 'ended' : null);
  } else if ((intent === 'approve' || intent === 'decline') && exactFields(form, ['intent', 'requestId'], ['note']) && adminUuid(form.get('requestId'))) {
    const requestId = form.get('requestId')!.toLowerCase(), note = form.get('note')?.trim();
    if (note && note.length > 500) return redirect(`${page}?notice=invalid#requests`, expectedOrigin);
    const expected = intent === 'approve' ? 'approved' : 'declined';
    result = await forward(dependencies.api, `${base}/access-requests/${requestId}/decision`, { decision: intent, ...(note ? { note } : {}) },
      accessRequestsContract, value => record(value.request) && value.request.id === requestId && value.request.state === expected ? expected : null);
  } else if (intent === 'create-group' && exactFields(form, ['intent', 'label', 'installationRevision']) && revision(form.get('installationRevision'))) {
    const label = form.get('label')!.trim();
    if (label.length < 2 || label.length > 70) return redirect(`${page}?notice=invalid#groups`, expectedOrigin);
    result = await forward(dependencies.api, `${base}/groups`, { label, expectedInstallationRevision: form.get('installationRevision') }, assignmentsContract,
      value => value.changed === true && adminUuid(value.id) ? 'group_created' : null);
  } else if ((intent === 'group-add' || intent === 'group-remove') && exactFields(form, ['intent', 'groupId', 'groupRevision', 'personId']) &&
      adminUuid(form.get('groupId')) && revision(form.get('groupRevision')) && adminUuid(form.get('personId')?.trim())) {
    const personId = form.get('personId')!.trim().toLowerCase(), groupId = form.get('groupId')!.toLowerCase();
    let termId: string | null = null;
    try {
      const response = await dependencies.api(`${base}/members/${personId}/term`);
      if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
      const term: unknown = await response.json().catch(() => null);
      if (response.ok && record(term) && term.contract === installationsContract && term.personId === personId && adminUuid(term.termId)) termId = term.termId.toLowerCase();
      else if (response.status === 404) return redirect(`${page}?notice=term_not_found#groups`, expectedOrigin);
    } catch (error) {
      if (error instanceof Error && error.message === 'signed_out') return actionNotSavedRedirect(page, expectedOrigin);
    }
    if (!termId) return redirect(`${page}?notice=unavailable#groups`, expectedOrigin);
    result = await forward(dependencies.api, `${base}/groups/${groupId}/membership`,
      { termId, expectedGroupRevision: form.get('groupRevision'), operation: intent === 'group-add' ? 'add' : 'remove' }, assignmentsContract,
      value => value.id === groupId ? 'group_changed' : null);
  } else return failure('Invalid request', 400);
  if ('signedOut' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?notice=${encodeURIComponent(result.notice)}`, expectedOrigin);
}
