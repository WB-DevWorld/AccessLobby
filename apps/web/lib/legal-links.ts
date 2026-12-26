import { actionFailurePage } from './action-failure';
import type { AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

export const legalLinksContract = 'accesslobby.legal-links.v0.1' as const;
export const adminLegalLinksContract = 'accesslobby.admin-legal-links.v0.1' as const;
import { defaultLegalLinks, legalDocuments, type LegalDocument, type LegalLink, type LegalLinks, type SupportLink } from './legal-link-defaults';
export { defaultLegalLinks, legalDocuments, legalLinkDefaults, legalRedirectPath, type LegalDocument, type LegalLink, type LegalLinks, type SupportLink } from './legal-link-defaults';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
const version = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

/** Same rule as the API: canonical public HTTPS pages only. */
export function safeLegalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 12 || value.length > 2048 || /[\x00-\x20\x7f-\x9f<>"'`\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.href !== value || /^https:\/\/[^/?#]*@/.test(value) || url.port ||
        !host.includes('.') || host.endsWith('.') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[') ||
        /(?:^|\.)(?:localhost|local|internal|lan|home|test|example|invalid)$/.test(host)) return null;
    return url.href;
  } catch { return null; }
}
/** Same rule as the API: an HTTPS page, or mailto: one plain address (no query). */
export function safeSupportUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('mailto:')) return safeLegalUrl(value);
  return value.length >= 12 && value.length <= 254 &&
    /^mailto:[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/.test(value) &&
    !/@(?:[^@]*\.)?(?:localhost|local|internal|lan|home|test|example|invalid)$/i.test(value) ? value : null;
}
export const supportContactDefaultText = 'Contact support';
/** The visible address for a mailto link, so people can copy it. */
export function supportAddress(link: SupportLink): string | null {
  return link.url.startsWith('mailto:') ? link.url.slice('mailto:'.length) : null;
}
export function safeLegalAnchorText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 2 || value.length > 80 || value !== value.trim() ||
      /[\x00-\x1f\x7f-\x9f<>]/.test(value) || /\s{2,}/.test(value)) return null;
  return value;
}

/** Any malformed field falls back to that document's default, never to a partial value. */
export function parseLegalLinks(value: unknown): LegalLinks {
  if (!record(value) || value.contract !== legalLinksContract) return defaultLegalLinks;
  const one = (document: LegalDocument): LegalLink => {
    const item = value[document];
    if (!record(item)) return defaultLegalLinks[document];
    const url = safeLegalUrl(item.url), anchorText = safeLegalAnchorText(item.anchorText);
    if (!url || !anchorText || (item.source !== 'configured' && item.source !== 'default')) return defaultLegalLinks[document];
    // The API names our own page by its full address. Here the short one is enough.
    return item.source === 'default' ? { ...defaultLegalLinks[document], anchorText } : { url, anchorText, source: 'configured' };
  };
  const links: LegalLinks = { privacy: one('privacy'), terms: one('terms') };
  if (record(value.support)) {
    const url = safeSupportUrl(value.support.url), anchorText = safeLegalAnchorText(value.support.anchorText);
    if (url && anchorText) links.support = { url, anchorText };
  }
  return links;
}

type Cached = { links: LegalLinks; until: number };
let cached: Cached | null = null;
const cacheMs = 60_000, failureCacheMs = 15_000;

/** Public read with a short in-process cache so page views do not spend the
 * API's socket-charged anonymous budget. Failure falls back to the defaults. */
export async function getLegalLinks(now = Date.now(), fetcher: typeof fetch = fetch): Promise<LegalLinks> {
  if (cached && cached.until > now) return cached.links;
  const base = process.env.API_INTERNAL_URL;
  let links = defaultLegalLinks, ok = false;
  if (base) {
    try {
      const response = await fetcher(`${base}/v1/legal-links`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2_000) });
      if (response.ok) { links = parseLegalLinks(await response.json()); ok = true; }
    } catch { /* Defaults below. */ }
  }
  cached = { links, until: now + (ok ? cacheMs : failureCacheMs) };
  return links;
}
export function resetLegalLinksCache() { cached = null; }

export type AdminLegalDocument = { url: string | null; anchorText: string | null; needsReview: boolean; updatedAt: string | null;
  updatedBy: string | null; reference: string | null };
export type AdminLegalLinks = { documents: Record<LegalDocument | 'support', AdminLegalDocument>; effective: LegalLinks; version: string; canManage: boolean };

export function parseAdminLegalLinks(value: unknown): AdminLegalLinks | null {
  if (!record(value) || value.contract !== adminLegalLinksContract || !record(value.documents) || !version(value.version) ||
      typeof value.canManage !== 'boolean' || !record(value.effective)) return null;
  const documents = {} as Record<LegalDocument | 'support', AdminLegalDocument>;
  for (const name of [...legalDocuments, 'support'] as const) {
    // An API without the support contact reads as "not set".
    const item = name === 'support' && value.documents.support === undefined
      ? { url: null, anchorText: null, needsReview: false, updatedAt: null, updatedBy: null, reference: null } : value.documents[name];
    if (!record(item) || typeof item.needsReview !== 'boolean') return null;
    const url = item.url === null ? null : name === 'support' ? safeSupportUrl(item.url) : safeLegalUrl(item.url), anchorText = item.anchorText === null ? null : safeLegalAnchorText(item.anchorText);
    if ((item.url !== null && url === null && !item.needsReview) || (item.anchorText !== null && anchorText === null && !item.needsReview) ||
        !(item.updatedAt === null || date(item.updatedAt)) || !(item.updatedBy === null || uuid(item.updatedBy)) ||
        !(item.reference === null || reference(item.reference)) || (item.updatedAt === null) !== (item.reference === null)) return null;
    documents[name] = { url, anchorText, needsReview: item.needsReview, updatedAt: item.updatedAt as string | null,
      updatedBy: item.updatedBy as string | null, reference: item.reference as string | null };
  }
  return { documents, effective: parseLegalLinks({ ...value.effective, contract: legalLinksContract }), version: value.version, canManage: value.canManage };
}

export const legalLinksNotices: Record<string, string> = {
  saved: 'Legal links saved. Public pages show the change within about a minute.',
  unchanged: 'No new change. Review the current links below.',
  invalid_legal_link_url: 'Use a public HTTPS page address, for example https://your-domain/privacy. Leave it blank to use the text on this website.',
  invalid_support_contact: 'Use an email address (for example support@your-domain) or a public HTTPS page. Leave it blank to remove the support contact.',
  invalid_legal_link_text: 'Use 2 to 80 characters of plain link text, without angle brackets.',
  stale_legal_links: 'The links changed since you opened this page. Nothing was saved. Review the current values and submit again.',
  invalid_legal_links: 'Check the addresses, link text and change reference.',
  unavailable: 'The update could not be confirmed. Check the current links before retrying.',
};

type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const page = '/admin/legal';
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });
export async function formBody(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength; if (length > 12_288) { await reader.cancel(); return null; } chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}

const formKeys = ['privacyUrl', 'privacyAnchorText', 'termsUrl', 'termsAnchorText', 'expectedVersion', 'reference'];
/** Optional together: a form without them (an older page) leaves the support contact unchanged. */
const supportKeys = ['supportUrl', 'supportAnchorText'];

/** A bare email address becomes a mailto: link; anything else must already be a valid support URL. */
export function supportUrlFromForm(raw: string): string | null {
  const value = /^[^\s:@/]+@[^\s:@/]+$/.test(raw) ? `mailto:${raw}` : raw;
  return safeSupportUrl(value);
}
export async function handleLegalLinksUpdate(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(page, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(page);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.activateApplications !== true) return error('Application operator access required', 403);
  const form = await formBody(request);
  const withSupport = form !== null && form.has('supportUrl');
  const expectedKeys = withSupport ? [...formKeys, ...supportKeys] : formKeys;
  if (!form || expectedKeys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !expectedKeys.includes(key))) return error('Invalid legal links', 400);
  const expectedVersion = form.get('expectedVersion'), changeReference = form.get('reference');
  if (!version(expectedVersion) || !reference(changeReference)) return error('Invalid legal links', 400);
  const body: Record<string, unknown> = { expectedVersion, reference: changeReference };
  let notice = 'unavailable';
  for (const document of legalDocuments) {
    const rawUrl = (form.get(`${document}Url`) ?? '').trim(), rawText = (form.get(`${document}AnchorText`) ?? '').trim().replace(/\s+/g, ' ');
    const url = rawUrl === '' ? null : safeLegalUrl(rawUrl), anchorText = rawText === '' ? null : safeLegalAnchorText(rawText);
    if (rawUrl !== '' && url === null) return redirect(`${page}?notice=invalid_legal_link_url`, expectedOrigin);
    if (rawText !== '' && anchorText === null) return redirect(`${page}?notice=invalid_legal_link_text`, expectedOrigin);
    body[document] = { url, anchorText };
  }
  if (withSupport) {
    const rawUrl = (form.get('supportUrl') ?? '').trim(), rawText = (form.get('supportAnchorText') ?? '').trim().replace(/\s+/g, ' ');
    const url = rawUrl === '' ? null : supportUrlFromForm(rawUrl), anchorText = rawText === '' ? null : safeLegalAnchorText(rawText);
    if (rawUrl !== '' && url === null) return redirect(`${page}?notice=invalid_support_contact`, expectedOrigin);
    if (rawText !== '' && anchorText === null) return redirect(`${page}?notice=invalid_legal_link_text`, expectedOrigin);
    body.support = { url, anchorText };
  }
  try {
    const response = await dependencies.api('/v1/admin/legal-links', { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(page);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.status === 403) return error('Application operator access required', 403);
    const parsed = parseAdminLegalLinks(value);
    if (response.ok && parsed && record(value) && typeof value.changed === 'boolean') {
      const matches = [...legalDocuments, 'support' as const].every(document => {
        if (!(document in body)) return true;
        const sent = body[document] as { url: string | null; anchorText: string | null };
        return parsed.documents[document].url === sent.url && parsed.documents[document].anchorText === sent.anchorText;
      });
      // Never describe an older or different result as this change.
      if (matches) notice = value.changed ? 'saved' : 'unchanged';
    } else if (!response.ok && Object.hasOwn(legalLinksNotices, code)) notice = code;
  } catch { /* A lost response does not establish whether the transaction committed. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
