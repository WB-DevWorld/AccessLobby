import { sharingAppId } from './sharing-permissions';

/** CNS-002: what a company declares before its apps may ask people for anything, and what those apps ask. */
export const companyChecksContract = 'accesslobby.company-checks.v0.1';
export const companyPath = (organizationId: string) => `/organizations/${organizationId}/outside-apps`;
export const companyReviewPath = '/admin/outside-companies';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const when = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): value is T => typeof value === 'string' && (allowed as readonly string[]).includes(value);
const link = (value: unknown): value is string => { try { return text(value, 500) && new URL(value).protocol === 'https:'; } catch { return false; } };

const states = ['not_started', 'waiting', 'not_approved', 'complete', 'confirm_again', 'terms_changed', 'website_unproven'] as const;
const decisions = ['requested', 'approved', 'rejected'] as const;
const needs = ['none', 'optional', 'needed'] as const;
export type CompanyState = typeof states[number];
export type Need = typeof needs[number];
export type CompanyCheck = { id: string; legalName: string; website: string; websiteProven: boolean; privacyNoticeUrl: string; privacyContact: string;
  submittedAt: string; status: typeof decisions[number]; confirmBy: string | null };
export type AppRequest = { id: string; purposeCode: string; version: number; purpose: string; name: Need; email: Need; work: Need; status: typeof decisions[number] };
type Named = { id: string; name: string };
const named = (value: unknown): value is Record<string, unknown> & Named => record(value) && sharingAppId(value.id) && text(value.name, 120);

function parseCheck(value: unknown): CompanyCheck | null {
  if (!record(value) || !sharingAppId(value.id) || !text(value.legalName, 200) || !text(value.website, 253) || typeof value.websiteProven !== 'boolean' || !link(value.privacyNoticeUrl) ||
      !text(value.privacyContact, 254) || !when(value.submittedAt) || !oneOf(value.status, decisions) || !(value.confirmBy === null || when(value.confirmBy))) return null;
  return { id: value.id, legalName: value.legalName, website: value.website, websiteProven: value.websiteProven, privacyNoticeUrl: value.privacyNoticeUrl,
    privacyContact: value.privacyContact, submittedAt: value.submittedAt, status: value.status, confirmBy: value.confirmBy };
}
function parseRequest(value: unknown): AppRequest | null {
  if (!record(value) || !sharingAppId(value.id) || !text(value.purposeCode, 40) || !Number.isSafeInteger(value.version) || !text(value.purpose, 300) ||
      !oneOf(value.name, needs) || !oneOf(value.email, needs) || !oneOf(value.work, needs) || !oneOf(value.status, decisions)) return null;
  return { id: value.id, purposeCode: value.purposeCode, version: value.version as number, purpose: value.purpose, name: value.name, email: value.email, work: value.work, status: value.status };
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export type Company = { organization: Named; stops: { open: number; overdue: number }; state: CompanyState; latest: CompanyCheck | null; approved: CompanyCheck | null; terms: { version: string; lines: string[] };
  applications: (Named & { provenHost: string | null; requests: AppRequest[] })[] };
export function parseCompany(value: unknown, organizationId: string): Company | null {
  if (!record(value) || value.contract !== companyChecksContract || !named(value.organization) || value.organization.id !== organizationId || !oneOf(value.state, states) ||
      !record(value.stops) || !count(value.stops.open) || !count(value.stops.overdue) || !record(value.terms) || !text(value.terms.version, 40) || !Array.isArray(value.terms.lines) || !value.terms.lines.every(line => text(line, 1000)) ||
      !Array.isArray(value.applications) || value.applications.length > 50) return null;
  const latest = value.latest === null ? null : parseCheck(value.latest), approved = value.approved === null ? null : parseCheck(value.approved);
  if ((value.latest !== null && !latest) || (value.approved !== null && !approved)) return null;
  const applications: Company['applications'] = [];
  for (const app of value.applications) {
    if (!record(app) || !named(app) || !(app.provenHost === null || text(app.provenHost, 253)) || !Array.isArray(app.requests)) return null;
    const requests: (AppRequest | null)[] = app.requests.map(parseRequest);
    if (requests.some(item => !item)) return null;
    applications.push({ id: app.id as string, name: app.name as string, provenHost: app.provenHost, requests: requests as AppRequest[] });
  }
  return { organization: { id: organizationId, name: value.organization.name }, stops: { open: value.stops.open, overdue: value.stops.overdue }, state: value.state, latest, approved, terms: { version: value.terms.version, lines: value.terms.lines }, applications };
}

const appStates = ['offered', 'accepted', 'active'] as const;
export const appMissing = { company_check: 'a completed company check', sign_in_request: 'an approved sign-in request', domain_proof: 'proof of its website' } as const;
/** EXT-003: an organization's app on its way to being open to people outside. */
export type OutsideApp = Named & { version: string; organization: Named; state: typeof appStates[number]; reviewed: boolean; missing: (keyof typeof appMissing)[] };
export const appDecisions = ['accept', 'return', 'activate'] as const;
export const appVersion = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,17})$/.test(value);
export type CompanyQueue = { truncated: boolean; apps: OutsideApp[]; overdue: { organization: Named; waiting: number; oldestDeleteBy: string }[]; ending: { organization: Named; confirmBy: string }[]; checks: (CompanyCheck & { organization: Named })[];
  requests: (Omit<AppRequest, 'status'> & { application: Named; organization: Named; neededReason: string | null; companyChecked: boolean })[] };
export function parseCompanyQueue(value: unknown): CompanyQueue | null {
  if (!record(value) || value.contract !== companyChecksContract || typeof value.truncated !== 'boolean' || !Array.isArray(value.checks) || !Array.isArray(value.requests) || !Array.isArray(value.overdue) || !Array.isArray(value.ending) || !Array.isArray(value.apps)) return null;
  const checks: CompanyQueue['checks'] = [], requests: CompanyQueue['requests'] = [];
  for (const item of value.checks) {
    const check = parseCheck(item);
    if (!check || !record(item) || !named(item.organization)) return null;
    checks.push({ ...check, organization: { id: item.organization.id, name: item.organization.name } });
  }
  for (const item of value.requests) {
    const request = record(item) ? parseRequest({ ...item, status: 'requested' }) : null;
    if (!request || !record(item) || !named(item.organization) || !named(item.application) || !(item.neededReason === null || text(item.neededReason, 500)) || typeof item.companyChecked !== 'boolean') return null;
    requests.push({ ...request, application: item.application, organization: item.organization, neededReason: item.neededReason, companyChecked: item.companyChecked });
  }
  const overdue: CompanyQueue['overdue'] = [];
  for (const item of value.overdue) {
    if (!record(item) || !named(item.organization) || !count(item.waiting) || !when(item.oldestDeleteBy)) return null;
    overdue.push({ organization: { id: item.organization.id, name: item.organization.name }, waiting: item.waiting, oldestDeleteBy: item.oldestDeleteBy });
  }
  const ending: CompanyQueue['ending'] = [];
  for (const item of value.ending) {
    if (!record(item) || !named(item.organization) || !when(item.confirmBy)) return null;
    ending.push({ organization: { id: item.organization.id, name: item.organization.name }, confirmBy: item.confirmBy });
  }
  const apps: OutsideApp[] = [];
  for (const item of value.apps) {
    if (!record(item) || !named(item) || !named(item.organization) || !appVersion(item.version) || !oneOf(item.state, appStates) || typeof item.reviewed !== 'boolean' ||
        !Array.isArray(item.missing) || !item.missing.every(part => typeof part === 'string' && Object.hasOwn(appMissing, part))) return null;
    apps.push({ id: item.id as string, name: item.name as string, version: item.version, organization: { id: item.organization.id, name: item.organization.name }, state: item.state, reviewed: item.reviewed,
      missing: item.missing as OutsideApp['missing'] });
  }
  return { truncated: value.truncated, overdue, ending, checks, requests, apps };
}

export function companyStatus(state: CompanyState): { label: string; tone: 'success' | 'neutral' | 'warning'; detail: string } {
  switch (state) {
    case 'complete': return { label: 'Checked', tone: 'success', detail: 'Your apps may ask people for what a reviewer approved.' };
    case 'waiting': return { label: 'Waiting for review', tone: 'neutral', detail: 'An AccessLobby reviewer checks this next. Your apps cannot ask people for anything until then.' };
    case 'not_approved': return { label: 'Not approved', tone: 'warning', detail: 'A reviewer did not approve this. Correct the details and send them again.' };
    case 'confirm_again': return { label: 'Confirm again', tone: 'warning', detail: 'A year has passed. Your apps receive nothing until you confirm these details again and they are approved.' };
    case 'terms_changed': return { label: 'Terms changed', tone: 'warning', detail: 'The terms are new. Your apps receive nothing until you accept them and they are approved.' };
    case 'website_unproven': return { label: 'Website not proven', tone: 'warning', detail: 'None of your apps currently proves this website. Prove it from the app’s page in developer tools.' };
    case 'not_started': return { label: 'Not started', tone: 'neutral', detail: 'Send your company’s details. Your apps cannot ask people for anything until a reviewer approves them.' };
  }
}
/** The day the approved check ends, once it is at most 60 days away and nothing newer waits for review (CNS-007). */
export function confirmSoon({ state, latest, approved }: Pick<Company, 'state' | 'latest' | 'approved'>, now = Date.now()): string | null {
  if (state !== 'complete' || latest?.status === 'requested' || !approved?.confirmBy) return null;
  return Date.parse(approved.confirmBy) - now <= 60 * 86_400_000 ? approved.confirmBy : null;
}
export const needLabel: Record<Need, string> = { none: 'Not asked', optional: 'Optional', needed: 'Needed' };
export const requestLabel = { requested: 'Waiting for review', approved: 'Approved', rejected: 'Not approved' } as const;

type Notice = { text: string; good: boolean };
export const companyNotices: Record<string, Notice> = {
  submitted: { text: 'Sent. An AccessLobby reviewer checks it next.', good: true },
  proposed: { text: 'Sent. An AccessLobby reviewer checks what your app asks for next.', good: true },
  offered: { text: 'Offer sent. The organization’s owners and administrators can accept it within 14 days.', good: true },
  invalid_installation_offer: { text: 'Not sent. Paste the organization’s AccessLobby ID.', good: false },
  organization_not_found: { text: 'Not sent. No active organization has this ID.', good: false },
  installation_exists: { text: 'Not sent. This organization already uses the app or has an open offer.', good: false },
  application_not_active: { text: 'Not sent. The app is not active yet.', good: false },
  invalid_legal_name: { text: 'Not sent. Enter the company’s legal name, 2 to 200 characters.', good: false },
  invalid_website: { text: 'Not sent. Enter the website name only, such as shop.example.', good: false },
  invalid_privacy_notice: { text: 'Not sent. The privacy notice must be an https address on the website you entered.', good: false },
  invalid_privacy_contact: { text: 'Not sent. Enter an email address for privacy questions.', good: false },
  company_terms_changed: { text: 'Not sent. The terms changed. Read them again, then send.', good: false },
  company_check_open: { text: 'Not sent. Your earlier details are still waiting for review.', good: false },
  invalid_sharing_request: { text: 'Not sent. Give a purpose of 10 to 300 characters, and a reason when anything is needed.', good: false },
  sharing_request_open: { text: 'Not sent. An earlier version for this purpose is still waiting for review.', good: false },
  sharing_not_available: { text: 'Not sent. This app cannot ask people for permission.', good: false },
  unavailable: { text: 'We could not confirm the result. Check this page before trying again.', good: false },
};
export const companyReviewNotices: Record<string, Notice> = {
  approved: { text: 'Approved.', good: true }, rejected: { text: 'Not approved. The company can send a new version.', good: true },
  unchanged: { text: 'Already recorded. Nothing changed.', good: true },
  accept: { text: 'Accepted as an outside app. It stays closed until it is opened.', good: true },
  return: { text: 'Given back. The company can change the app now.', good: true },
  activate: { text: 'Opened. People can sign in to this app once they allow it.', good: true },
  application_review_required: { text: 'Not saved. Review the app first, or again if it changed.', good: false },
  company_check_required: { text: 'Not saved. The company’s check is not complete.', good: false },
  sign_in_request_required: { text: 'Not saved. The app’s sign-in request is not approved yet.', good: false },
  origin_proof_required: { text: 'Not saved. The app’s website no longer proves that it belongs to the company.', good: false },
  origin_proof_unavailable: { text: 'Not saved. The proof of the app’s website could not be read. Try again.', good: false },
  application_owner_unavailable: { text: 'Not saved. The person who registered the app has no active account.', good: false },
  outside_app_unavailable: { text: 'Not saved. The app is not at this step any more.', good: false },
  stale_outside_app_decision: { text: 'Not saved. The app changed while you were reading. Look at it again, then choose.', good: false },
  independent_reviewer_required: { text: 'Not saved. Someone with no part in this company must decide.', good: false },
  website_unproven: { text: 'Not saved. None of the company’s apps proves this website yet.', good: false },
  company_terms_changed: { text: 'Not saved. The terms changed since the company sent this. It must send it again.', good: false },
  organization_unavailable: { text: 'Not saved. The organization is not active.', good: false },
  company_check_closed: { text: 'Not saved. This was already decided.', good: false },
  sharing_request_closed: { text: 'Not saved. This was already decided.', good: false },
  sharing_not_available: { text: 'Not saved. The app changed owner or cannot ask people for permission.', good: false },
  invalid_reference: { text: 'Not saved. Enter a change reference of 4 to 120 letters, numbers or . _ : / -', good: false },
  unavailable: { text: 'We could not confirm the result. Check the list before trying again.', good: false },
};
