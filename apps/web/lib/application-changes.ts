import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid, type AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';
import { validPersonReference } from './person-controls-model';
import { dnsWait } from './dns-wait';

/** CHG-001: a new address or entry rule for an app that is already in use. */
export const applicationChangeContract = 'accesslobby.application-change.v0.1';
export const adminApplicationChangesContract = 'accesslobby.admin-application-changes.v0.1';
export const admissions = ['authenticated_open', 'grant_required'] as const;
export type Admission = typeof admissions[number];
export type ApplicationSettings = { redirectUri: string; logoutUri: string; backchannelLogoutUri: string | null; admission: Admission };
const statuses = ['requested', 'approved', 'switching', 'done', 'declined', 'withdrawn'] as const;
const problems = ['sign_in_service_unavailable', 'sign_in_settings_differ', 'address_proof_missing', 'address_proof_unavailable', 'application_changed', 'review_not_current'] as const;
export type ChangeProblem = typeof problems[number];
export type ApplicationChange = { id: string; status: typeof statuses[number]; revision: number; requestedAt: string; note: string;
  from: ApplicationSettings; to: ApplicationSettings; proof: { host: string; value: string; checkedAt: string | null } | null;
  reviewedAt: string | null; reviewNote: string | null; problem: ChangeProblem | null; closedAt: string | null };
export type ApplicationChangeView = { application: { id: string; clientId: string; name: string; platform: 'web' | 'wordpress'; configurationHash: string };
  current: ApplicationSettings; canChange: boolean; peopleWithoutGrant: number; change: ApplicationChange | null };
export type WaitingApplicationChange = ApplicationChange & { application: { id: string; clientId: string; name: string; organization: string | null; people: number };
  requestedBy: string; yours: boolean; canDecide: boolean };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const date = (value: unknown): value is string => text(value, 40) && Number.isFinite(Date.parse(value));
const optional = <T>(value: unknown, check: (value: unknown) => value is T): value is T | null => value === null || check(value);
const address = (value: unknown): value is string => text(value, 2048) && /^https?:\/\/[^\s<>"]+$/.test(value);
const note = (value: unknown): value is string => text(value, 1000);

function settings(value: unknown): ApplicationSettings | null {
  if (!record(value) || !address(value.redirectUri) || !address(value.logoutUri) || !optional(value.backchannelLogoutUri, address) ||
      !admissions.includes(value.admission as Admission)) return null;
  return { redirectUri: value.redirectUri, logoutUri: value.logoutUri, backchannelLogoutUri: value.backchannelLogoutUri, admission: value.admission as Admission };
}
function parseChange(value: unknown): ApplicationChange | null {
  if (!record(value) || !adminUuid(value.id) || !statuses.includes(value.status as ApplicationChange['status']) || !whole(value.revision) || !date(value.requestedAt) || !note(value.note) ||
      !optional(value.reviewedAt, date) || !optional(value.reviewNote, note) || !optional(value.closedAt, date) ||
      !(value.problem === null || problems.includes(value.problem as ChangeProblem))) return null;
  const from = settings(value.from), to = settings(value.to), raw = value.proof;
  if (!from || !to) return null;
  let proof: ApplicationChange['proof'] = null;
  if (raw !== null) {
    if (!record(raw) || !text(raw.host, 253) || !text(raw.value, 255) || !optional(raw.checkedAt, date)) return null;
    proof = { host: raw.host, value: raw.value, checkedAt: raw.checkedAt };
  }
  return { id: value.id, status: value.status as ApplicationChange['status'], revision: value.revision, requestedAt: value.requestedAt, note: value.note, from, to, proof,
    reviewedAt: value.reviewedAt, reviewNote: value.reviewNote, problem: value.problem as ChangeProblem | null, closedAt: value.closedAt };
}
const clientId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value);

export function parseApplicationChange(value: unknown, applicationId: string): ApplicationChangeView | null {
  if (!record(value) || value.contract !== applicationChangeContract || !record(value.application) || typeof value.canChange !== 'boolean' || !whole(value.peopleWithoutGrant)) return null;
  const app = value.application, current = settings(value.current), change = value.change === null ? null : parseChange(value.change);
  if (!adminUuid(app.id) || app.id.toLowerCase() !== applicationId.toLowerCase() || !clientId(app.clientId) || !text(app.name, 120) ||
      !(app.platform === 'web' || app.platform === 'wordpress') || typeof app.configurationHash !== 'string' || !/^[0-9a-f]{64}$/.test(app.configurationHash) ||
      !current || (value.change !== null && !change)) return null;
  return { application: { id: app.id, clientId: app.clientId, name: app.name, platform: app.platform, configurationHash: app.configurationHash },
    current, canChange: value.canChange, peopleWithoutGrant: value.peopleWithoutGrant, change };
}

export function parseWaitingApplicationChanges(value: unknown): { truncated: boolean; changes: WaitingApplicationChange[] } | null {
  if (!record(value) || value.contract !== adminApplicationChangesContract || typeof value.truncated !== 'boolean' || !Array.isArray(value.changes) || value.changes.length > 100) return null;
  const changes: WaitingApplicationChange[] = [];
  for (const item of value.changes as unknown[]) {
    const change = parseChange(item);
    if (!change || !record(item) || !record(item.application) || !adminUuid(item.requestedBy) || typeof item.yours !== 'boolean' || typeof item.canDecide !== 'boolean') return null;
    const app = item.application;
    if (!adminUuid(app.id) || !clientId(app.clientId) || !text(app.name, 120) || !(app.organization === null || text(app.organization, 200)) || !whole(app.people)) return null;
    changes.push({ ...change, application: { id: app.id, clientId: app.clientId, name: app.name, organization: app.organization, people: app.people },
      requestedBy: item.requestedBy, yours: item.yours, canDecide: item.canDecide });
  }
  return { truncated: value.truncated, changes };
}

export const admissionLabels: Record<Admission, string> = { authenticated_open: 'Anyone signed in to AccessLobby', grant_required: 'Only people you give access' };
/** The same choices, said to someone who is not the owner. */
export const reviewerAdmissionLabels: Record<Admission, string> = { ...admissionLabels, grant_required: 'Only people the owner gives access' };
export const settingLabels = { redirectUri: 'Callback URL', logoutUri: 'Logout return URL', backchannelLogoutUri: 'Backchannel logout URL', admission: 'Who can enter' } as const;

/** Only what the request changes, in words. */
export function changedSettings(change: Pick<ApplicationChange, 'from' | 'to'>, admissionWords = admissionLabels): { label: string; from: string; to: string }[] {
  const words = (from: ApplicationSettings, key: keyof ApplicationSettings) => key === 'admission' ? admissionWords[from.admission] : from[key] ?? 'None';
  return (Object.keys(settingLabels) as (keyof ApplicationSettings)[]).filter(key => change.from[key] !== change.to[key])
    .map(key => ({ label: settingLabels[key], from: words(change.from, key), to: words(change.to, key) }));
}

/** What an owner needs to know when a change is held up. */
export const applicationChangeProblems: Record<ChangeProblem, string> = {
  sign_in_service_unavailable: 'The sign-in service could not be reached. We keep trying. People sign in at the present address until it works.',
  sign_in_settings_differ: 'This app’s sign-in settings differ from its registration, so nothing was changed. Contact support.',
  address_proof_missing: 'The DNS record was not found when we checked again, so nothing was changed. Put it back, then switch again.',
  address_proof_unavailable: 'Your domain did not answer when we checked again, so nothing was changed. Try to switch again.',
  application_changed: 'The app’s settings changed after you asked, so this request can no longer be used. Withdraw it and ask again.',
  review_not_current: 'The reviewer who approved this can no longer approve changes, so someone else has to review it. You have nothing to do.',
};

export const applicationChangeNotices: Record<string, string> = {
  requested: 'Request saved. Your app keeps its present settings for now.',
  proved: 'Address proved. An operator can now review the request.',
  withdrawn: 'Request withdrawn. Your app keeps its present settings.',
  switching: 'The switch has started. Move your app to the new address now.',
  invalid_application_change_note: 'Say why in 10 to 500 characters. Nothing was saved.',
  invalid_admission: 'Choose who can enter. Nothing was saved.',
  invalid_application_url: 'Use full https:// addresses without a # part or a sign-in name. Nothing was saved.',
  application_origin_mismatch: 'All the addresses must be on the same site. Nothing was saved.',
  application_path_mismatch: 'For WordPress, the callback and logout addresses must use the same wp-login.php page. Nothing was saved.',
  application_change_empty: 'These are already the app’s settings, so there is nothing to change.',
  public_domain_required: 'Use an address on a public domain you control, so that it can be proved. Nothing was saved.',
  application_change_unavailable: 'Only an active app can be changed here.',
  application_changed: 'The app’s settings changed after this page loaded. Check them and try again.',
  application_change_open: 'A change is already open for this app. Finish or withdraw it first.',
  application_change_moved_on: 'This request moved on after the page loaded. Its present state is below.',
  application_change_not_found: 'That request was not found. The present state is below.',
  application_change_switching: 'The switch is already running, so it cannot be withdrawn.',
  origin_proof_missing: `The DNS record was not found. ${dnsWait} Check the name and value, then try again.`,
  origin_verification_unavailable: 'Your domain did not answer. Try again in a few minutes.',
  unavailable: 'The result could not be confirmed. Check the state below before trying again.',
};
export const applicationChangeSuccesses = ['requested', 'proved', 'withdrawn', 'switching'];

export const changeReviewNotices: Record<string, string> = {
  approved: 'Approved. The app’s owner now chooses when to switch to the new address.',
  done: 'Approved. The new entry rule is in use.',
  declined: 'Declined. The app keeps its settings, and its owner can read why.',
  invalid_application_change_decision: 'Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.',
  invalid_application_change_note: 'Tell the owner why in 10 to 500 characters. Nothing was decided.',
  application_change_moved_on: 'That request changed after the page loaded. Read it again before you decide.',
  application_change_not_found: 'That request was not found.',
  application_changed: 'The app’s settings changed after the owner asked, so this cannot be approved. Decline it so that the owner can ask again.',
  origin_proof_required: 'The owner has not proved the new address yet.',
  independent_reviewer_required: 'You asked for this change or manage the app, so someone else must review it.',
  unavailable: 'The result could not be confirmed. Check the list before trying again.',
};
export const changeReviewSuccesses = ['approved', 'done', 'declined'];

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (reason: string, status: number) => actionFailurePage(reason, status, headers);
const back = (page: string, notice: string, expectedOrigin: string) =>
  new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
type Api = (path: string, init: { method: string; body: object }) => Promise<Response>;
/** Reads a form that has exactly the named fields, once each. */
async function exactForm(request: Request, fields: (intent: string) => string[] | null): Promise<Record<string, string> | null> {
  const form = await boundedForm(request, 16384), names = form && fields(form.get('intent') ?? '');
  return form && names && [...form.keys()].sort().join() === [...names].sort().join() ? Object.fromEntries(form) : null;
}

const steps = { prove: ['proof', 'proved'], switch: ['switch', 'switching'], withdraw: ['withdraw', 'withdrawn'] } as const;
const requestFields = ['intent', 'redirectUri', 'logoutUri', 'backchannelLogoutUri', 'admission', 'note', 'expectedConfigurationHash'];

/** Every form on the owner's page. Each names the settings or the revision the person was looking at. */
export async function handleApplicationChange(request: Request, expectedOrigin: string, appId: string, dependencies: { hasSession: () => Promise<boolean>; api: Api }) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/change`, base = `/v1/applications/${id}/change`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await exactForm(request, intent => intent === 'request' ? requestFields : Object.hasOwn(steps, intent) ? ['intent', 'changeId', 'expectedRevision'] : null);
  if (!form || (form.intent !== 'request' && (!adminUuid(form.changeId) || !/^\d{1,9}$/.test(form.expectedRevision ?? '')))) return error('Invalid change', 400);
  const step = form.intent === 'request' ? null : steps[form.intent as keyof typeof steps];
  const path = step ? `${base}/${form.changeId!.toLowerCase()}/${step[0]}` : base;
  const body = step ? { expectedRevision: Number(form.expectedRevision) } : { redirectUri: form.redirectUri!.trim(), logoutUri: form.logoutUri!.trim(),
    backchannelLogoutUri: form.backchannelLogoutUri!.trim() || null, admission: form.admission, note: form.note, expectedConfigurationHash: form.expectedConfigurationHash };
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(path, { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null), view = response.ok ? parseApplicationChange(result, id) : null;
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    // A switch can answer that a new review is needed instead. The page then says so by itself.
    if (view) notice = form.intent === 'switch' && view.change?.status === 'requested' ? 'application_change_moved_on' : step?.[1] ?? 'requested';
    else if (!response.ok && Object.hasOwn(applicationChangeNotices, code)) notice = code;
    else if (response.status === 400) return error('Invalid change', 400);
    else if (response.status === 403) return error('Current account access required', 403);
    else if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the change was saved. */ }
  return back(page, notice, expectedOrigin);
}

const reviewPage = '/admin/changes';
type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;

export async function handleChangeReview(request: Request, expectedOrigin: string, dependencies: { getAccess: () => Promise<Access>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(reviewPage, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(reviewPage);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  const form = await exactForm(request, intent => intent === 'approve' || intent === 'decline' ? ['intent', 'changeId', 'expectedRevision', 'reference', 'note'] : null);
  if (!form || !adminUuid(form.changeId) || !/^\d{1,9}$/.test(form.expectedRevision ?? '')) return error('Invalid change', 400);
  const id = form.changeId.toLowerCase(), reference = form.reference!.trim(), words = form.note!.trim() || null;
  let notice = 'unavailable';
  if (!validPersonReference(reference)) notice = 'invalid_application_change_decision';
  else if (form.intent === 'decline' && !words) notice = 'invalid_application_change_note';
  else try {
    const response = await dependencies.api(`/v1/admin/application-changes/${id}/decision`, { method: 'POST',
      body: { decision: form.intent, reference, note: words, expectedRevision: Number(form.expectedRevision) } });
    if (response.status === 401) return actionNotSavedRedirect(reviewPage, expectedOrigin);
    const body: unknown = await response.json().catch(() => null), code = record(body) && typeof body.error === 'string' ? body.error : '';
    if (operatorStepUpDenied(response.status, body)) return operatorStepUpRedirect(reviewPage);
    if (response.ok && record(body) && body.contract === adminApplicationChangesContract && body.id === id && changeReviewSuccesses.includes(String(body.status))) notice = String(body.status);
    else if (!response.ok && Object.hasOwn(changeReviewNotices, code)) notice = code;
    else if (response.status === 403) return error('You cannot review this request', 403);
  } catch { /* A lost response does not establish whether the decision committed. */ }
  return back(reviewPage, notice, expectedOrigin);
}
