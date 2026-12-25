import { actionFailurePage } from './action-failure';
import type { AdminAccess } from './admin-model';
import { accountLoginHref, actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { formBody, safeLegalUrl } from './legal-links';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

/** LEG-003: which version of the terms a person agreed to. */
export const termsAcceptanceContract = 'accesslobby.terms-acceptance.v0.1';
export const adminTermsVersionsContract = 'accesslobby.admin-terms-versions.v0.1';
export const accountTermsPath = '/v1/account/terms';
export const adminTermsPath = '/v1/admin/terms-versions';
export const termsPage = '/identity/terms';
const adminPage = '/admin/legal';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
export const termsVersionName = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$/.test(value);
const plain = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && value.length <= 500 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);

export type TermsVersion = { version: string; termsUrl: string; privacyUrl: string; changes: string; publishedAt: string };
export type AcceptedTerms = { version: string; termsUrl: string; acceptedAt: string };
export type AccountTerms = { current: TermsVersion | null; acceptedAt: string | null; accepted: AcceptedTerms[] };
export type PublishedTerms = TermsVersion & { reference: string; people: number };
export type AdminTerms = { canManage: boolean; pagesReady: boolean; versions: PublishedTerms[] };

function parseVersion(value: unknown): TermsVersion | null {
  if (!record(value) || !termsVersionName(value.version) || !plain(value.changes) || !date(value.publishedAt)) return null;
  const termsUrl = safeLegalUrl(value.termsUrl), privacyUrl = safeLegalUrl(value.privacyUrl);
  return termsUrl && privacyUrl ? { version: value.version, termsUrl, privacyUrl, changes: value.changes, publishedAt: value.publishedAt } : null;
}
export function parseAccountTerms(value: unknown): AccountTerms | null {
  if (!record(value) || value.contract !== termsAcceptanceContract || !Array.isArray(value.accepted) || value.accepted.length > 50 ||
      !(value.acceptedAt === null || date(value.acceptedAt))) return null;
  const current = value.current === null ? null : parseVersion(value.current);
  if ((value.current !== null && !current) || (!current && value.acceptedAt !== null)) return null;
  const accepted: AcceptedTerms[] = [];
  for (const item of value.accepted) {
    const termsUrl = record(item) ? safeLegalUrl(item.termsUrl) : null;
    if (!record(item) || !termsVersionName(item.version) || !termsUrl || !date(item.acceptedAt)) return null;
    accepted.push({ version: item.version, termsUrl, acceptedAt: item.acceptedAt });
  }
  return { current, acceptedAt: value.acceptedAt, accepted };
}
export function parseAdminTerms(value: unknown): AdminTerms | null {
  if (!record(value) || value.contract !== adminTermsVersionsContract || typeof value.canManage !== 'boolean' || typeof value.pagesReady !== 'boolean' ||
      !Array.isArray(value.versions) || value.versions.length > 50) return null;
  const versions: PublishedTerms[] = [];
  for (const item of value.versions) {
    const parsed = parseVersion(item);
    if (!parsed || !record(item) || !reference(item.reference) || typeof item.people !== 'number' || !Number.isSafeInteger(item.people) || item.people < 0) return null;
    versions.push({ ...parsed, reference: item.reference, people: item.people });
  }
  return { canManage: value.canManage, pagesReady: value.pagesReady, versions };
}

export const accountTermsNotices: Record<string, { role: 'status' | 'alert'; text: string }> = {
  terms_accepted: { role: 'status', text: 'Thank you. Your agreement is recorded.' },
  terms_already_accepted: { role: 'status', text: 'You had already agreed to this version. The first date stays.' },
  terms_version_changed: { role: 'alert', text: 'A newer version was published while this page was open. Nothing was recorded. Read the newer version below.' },
  terms_unavailable: { role: 'alert', text: 'We could not confirm the result. Check below whether your agreement is recorded before you try again.' },
};
export const adminTermsNotices: Record<string, { role: 'status' | 'alert'; text: string }> = {
  terms_published: { role: 'status', text: 'Version published. People are now asked to agree to it when they open their account.' },
  terms_unchanged: { role: 'status', text: 'This version was already published. Nothing changed.' },
  invalid_terms_version: { role: 'alert', text: 'Check the version, the summary (10 to 500 characters, one paragraph) and the change reference.' },
  terms_version_exists: { role: 'alert', text: 'That version was published before. Use a new one.' },
  stale_terms_version: { role: 'alert', text: 'Another version was published since you opened this page. Review it below.' },
  legal_pages_not_hosted: { role: 'alert', text: 'Save the addresses of the reviewed terms and privacy notice first. Drafts cannot be published.' },
  terms_publish_unavailable: { role: 'alert', text: 'The result could not be confirmed. Check the versions below before you try again.' },
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });
const onlyOnce = (form: URLSearchParams | null, keys: string[]): form is URLSearchParams =>
  form !== null && keys.every(key => form.getAll(key).length === 1) && Array.from(form.keys()).every(key => keys.includes(key));
type Api = (path: string, init: { method: string; body: object }) => Promise<Response>;

/** POST /identity/terms/action: the signed-in person agrees to the version they were shown. */
export async function handleTermsAcceptance(request: Request, origin: string, dependencies: { getIdentity: () => Promise<CurrentIdentityResult>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref(termsPage), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await formBody(request);
  if (!onlyOnce(form, ['version']) || !termsVersionName(form.get('version'))) return error('Invalid terms version', 400);
  const version = form.get('version');
  let notice = 'terms_unavailable';
  try {
    const response = await dependencies.api(accountTermsPath, { method: 'POST', body: { version, accept: true } });
    if (response.status === 401) return redirect(accountLoginHref(termsPage), origin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value: unknown = await response.json().catch(() => null), terms = parseAccountTerms(value);
    // Only an answer that shows this version as accepted counts as recorded.
    if (response.status === 200 && terms?.current?.version === version && terms?.acceptedAt && record(value)) notice = value.changed === true ? 'terms_accepted' : 'terms_already_accepted';
    else if (record(value) && ((response.status === 409 && value.error === 'terms_version_changed') || (response.status === 404 && value.error === 'terms_version_not_found'))) notice = 'terms_version_changed';
  } catch { /* An uncertain reply does not establish that the action failed. */ }
  return redirect(`${termsPage}?notice=${notice}`, origin);
}

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
/** POST /admin/legal/terms/action: an application operator publishes a version. */
export async function handleTermsPublication(request: Request, origin: string, dependencies: { getAccess: () => Promise<Access>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(adminPage, origin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(adminPage);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.activateApplications !== true) return error('Application operator access required', 403);
  const form = await formBody(request);
  if (!onlyOnce(form, ['version', 'changes', 'previous', 'reference'])) return error('Invalid terms version', 400);
  const version = form.get('version')!.trim(), changes = form.get('changes')!.trim().replace(/\s+/g, ' '), previous = form.get('previous')!, changeReference = form.get('reference')!.trim();
  if (previous !== '' && !termsVersionName(previous)) return error('Invalid terms version', 400);
  const back = (notice: string) => redirect(`${adminPage}?notice=${notice}#terms-versions`, origin);
  if (!termsVersionName(version) || !plain(changes) || !reference(changeReference)) return back('invalid_terms_version');
  let notice = 'terms_publish_unavailable';
  try {
    const response = await dependencies.api(adminTermsPath, { method: 'POST', body: { version, changes, previous: previous || null, reference: changeReference } });
    if (response.status === 401) return actionNotSavedRedirect(adminPage, origin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(adminPage);
    if (response.status === 403) return error('Application operator access required', 403);
    if (response.ok && parseAdminTerms(value)?.versions[0]?.version === version && record(value)) notice = value.changed === true ? 'terms_published' : 'terms_unchanged';
    else if (record(value) && !response.ok && typeof value.error === 'string' && value.error !== 'terms_published' && Object.hasOwn(adminTermsNotices, value.error)) notice = value.error;
  } catch { /* A lost response does not establish whether the version was published. */ }
  return back(notice);
}
