import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { safeApplicationLaunchUrl } from './application-launch';
import { actionNotSavedRedirect } from './auth-return';

/** DIR-001: app descriptions and the public app directory. The API decides
 * what is public; this file only checks and presents its answers. */
export const applicationDirectoryContract = 'accesslobby.application-directory.v0.1';
export const applicationListingContract = 'accesslobby.application-listing.v0.1';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const appName = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value);
export const validDescription = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && value.length <= 560 &&
  !/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value);
/** The one-line form the API stores, so a confirmed save can be compared. */
export const plainDescription = (value: string) => value.normalize('NFC').replace(/\s+/g, ' ').trim();
const cursor = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(value);

export type DirectoryApplication = { clientId: string; name: string; description: string; signupOpen: boolean; logo: boolean; launchUrl: string | null };
export type ApplicationDirectory = { applications: DirectoryApplication[]; nextCursor: string | null };

function parseDirectoryApplication(app: unknown): DirectoryApplication | null {
  return !record(app) || typeof app.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(app.clientId) || !appName(app.name) ||
    !validDescription(app.description) || typeof app.signupOpen !== 'boolean' || typeof app.logo !== 'boolean' ? null
    : { clientId: app.clientId, name: app.name, description: app.description, signupOpen: app.signupOpen, logo: app.logo,
      launchUrl: safeApplicationLaunchUrl(app.launchUrl) };
}

export type DescriptionSource = { url: string; title: string };
const longText = (value: unknown): value is string => typeof value === 'string' && value.length >= 40 && value.length <= 8000 &&
  !/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value);
/** Only plain https links leave this page. */
function descriptionSources(value: unknown): DescriptionSource[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  return value.flatMap(item => {
    if (!record(item) || typeof item.url !== 'string' || typeof item.title !== 'string' || !item.title || item.title.length > 253) return [];
    try { const url = new URL(item.url); return url.protocol === 'https:' && !url.username && !url.password ? [{ url: url.href, title: item.title }] : []; }
    catch { return []; }
  });
}

export type DirectoryApplicationDetail = DirectoryApplication & { longDescription: { text: string; writtenByAi: boolean; sources: DescriptionSource[] } | null };
export function parseDirectoryApplicationDetail(value: unknown, clientId: string): DirectoryApplicationDetail | null {
  if (!record(value) || value.contract !== applicationDirectoryContract || !record(value.application)) return null;
  const app = parseDirectoryApplication(value.application), long = value.application.longDescription;
  if (!app || app.clientId !== clientId) return null;
  if (long === null) return { ...app, longDescription: null };
  const sources = record(long) ? descriptionSources(long.sources) : null;
  // A text whose author is unknown is never shown as the owner's.
  return !record(long) || !longText(long.text) || typeof long.writtenByAi !== 'boolean' || !sources ? null
    : { ...app, longDescription: { text: long.text, writtenByAi: long.writtenByAi, sources } };
}

/** 'missing' covers every app the public may not see, real or not. */
export async function getDirectoryApplication(clientId: string, signedIn: SignedInRead, fetcher: typeof fetch = fetch):
  Promise<DirectoryApplicationDetail | 'missing' | 'sign_in' | 'unavailable'> {
  if (!/^[a-z0-9_-]{1,80}$/.test(clientId)) return 'missing';
  try {
    const response = await directoryResponse(`/${clientId}`, signedIn, fetcher);
    if (response === 'sign_in') return response;
    if (response?.status === 404) return 'missing';
    return response?.ok ? parseDirectoryApplicationDetail(await response.json(), clientId) ?? 'unavailable' : 'unavailable';
  } catch { return 'unavailable'; }
}

export function parseApplicationDirectory(value: unknown, q: string): ApplicationDirectory | null {
  if (!record(value) || value.contract !== applicationDirectoryContract || value.query !== q || !Array.isArray(value.applications) ||
      value.applications.length > 25 || !(value.nextCursor === null || cursor(value.nextCursor))) return null;
  const applications: DirectoryApplication[] = [];
  for (const item of value.applications) {
    const app = parseDirectoryApplication(item);
    if (!app) return null;
    applications.push(app);
  }
  return { applications, nextCursor: value.nextCursor as string | null };
}

export type DirectoryQuery = { q: string; after: string | null };
/** Null for a link that this page never makes. */
export function directoryQuery(value: { q?: string | string[]; after?: string | string[] }): DirectoryQuery | null {
  const { q = '', after = '' } = value;
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) || typeof after !== 'string' || (after && !cursor(after))) return null;
  return { q: q.trim(), after: after || null };
}
export function directoryHref({ q, after }: DirectoryQuery): string {
  const query = new URLSearchParams({ ...(q ? { q } : {}), ...(after ? { after } : {}) });
  return `/directory${query.size ? `?${query}` : ''}`;
}

/** Reads with the person's session, or gives null when nobody is signed in. */
export type SignedInRead = (path: string) => Promise<Response | null>;
/** The anonymous answer. Only when operators keep the directory for signed-in people does the person's own session ask again. */
async function directoryResponse(path: string, signedIn: SignedInRead, fetcher: typeof fetch): Promise<Response | 'sign_in' | null> {
  const response = await fetcher(`${process.env.API_INTERNAL_URL}/v1/public/applications${path}`,
    { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000) });
  if (response.status !== 403) return response;
  const refusal: unknown = await response.json();
  if (!record(refusal) || refusal.error !== 'directory_sign_in_required') return null;
  const own = await signedIn(`/v1/applications/directory${path}`);
  return !own || own.status === 401 ? 'sign_in' : own;
}

/** Null when the directory could not be checked, which is never shown as empty. */
export async function getApplicationDirectory({ q, after }: DirectoryQuery, signedIn: SignedInRead, fetcher: typeof fetch = fetch):
  Promise<ApplicationDirectory | 'sign_in' | null> {
  const query = new URLSearchParams({ ...(q ? { q } : {}), ...(after ? { after } : {}) });
  try {
    const response = await directoryResponse(query.size ? `?${query}` : '', signedIn, fetcher);
    if (response === 'sign_in') return response;
    return response?.ok ? parseApplicationDirectory(await response.json(), q) : null;
  } catch { return null; }
}

const blocks = ['protected', 'hidden', 'restricted', 'inactive'] as const;
export type ListingBlock = typeof blocks[number];
export type OwnerLongDescription = { text: string | null; origin: 'ai' | 'accepted' | 'owner' | null; sources: DescriptionSource[]; version: string; waiting: boolean; aiAvailable: boolean };
function ownerLongDescription(value: unknown): OwnerLongDescription | null {
  const sources = record(value) ? descriptionSources(value.sources) : null;
  return !record(value) || !sources || !(value.text === null || longText(value.text)) || !version(value.version) || typeof value.waiting !== 'boolean' || typeof value.aiAvailable !== 'boolean' ||
    !(value.origin === null ? value.text === null : ['ai', 'accepted', 'owner'].includes(String(value.origin))) ? null
    : { text: value.text as string | null, origin: value.origin as OwnerLongDescription['origin'], sources, version: value.version, waiting: value.waiting, aiAvailable: value.aiAvailable };
}
export type ApplicationListing = {
  application: { id: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled' };
  listing: { description: string | null; listed: boolean; shown: boolean; openToEveryone: boolean; block: ListingBlock | null; version: string;
    changedAt: string | null; changedAutomatically: boolean };
  longDescription: OwnerLongDescription;
  canChange: boolean;
};
const version = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value);

export function parseApplicationListing(value: unknown): ApplicationListing | null {
  if (!record(value) || value.contract !== applicationListingContract || !record(value.application) || !record(value.listing) ||
      typeof value.canChange !== 'boolean') return null;
  const app = value.application, l = value.listing, longDescription = ownerLongDescription(value.longDescription);
  if (!longDescription) return null;
  if (!adminUuid(app.id) || !appName(app.name) || !['requested', 'active', 'suspended', 'cancelled'].includes(String(app.status)) ||
      !(l.description === null || validDescription(l.description)) || typeof l.listed !== 'boolean' || typeof l.shown !== 'boolean' ||
      typeof l.openToEveryone !== 'boolean' ||
      !(l.block === null || blocks.includes(l.block as ListingBlock)) || !version(l.version) || typeof l.changedAutomatically !== 'boolean' ||
      !(l.changedAt === null || (typeof l.changedAt === 'string' && Number.isFinite(Date.parse(l.changedAt)))) ||
      // Being shown is never claimed against the reasons that prevent it.
      l.shown !== (l.listed && l.block === null) || (l.listed && l.description === null)) return null;
  return { application: { id: app.id.toLowerCase(), name: app.name, status: app.status as ApplicationListing['application']['status'] },
    listing: { description: l.description as string | null, listed: l.listed, shown: l.shown, openToEveryone: l.openToEveryone, block: l.block as ListingBlock | null,
      version: l.version, changedAt: l.changedAt as string | null, changedAutomatically: l.changedAutomatically }, longDescription, canChange: value.canChange };
}

/** Who finds the app in the directory now, and why. */
export function listingState({ listing }: ApplicationListing): { tone: 'success' | 'neutral' | 'warning'; label: string; detail: string } {
  if (listing.shown) return listing.openToEveryone
    ? { tone: 'success', label: 'Public', detail: 'Anyone can find this app in the app directory without signing in.' }
    : { tone: 'success', label: 'Listed', detail: 'Signed-in people can find this app in the app directory. AccessLobby has closed the directory to visitors who are not signed in.' };
  const tone = listing.listed ? 'warning' as const : 'neutral' as const, label = 'Not listed';
  switch (listing.block) {
    case 'hidden': return { tone, label, detail: 'This app is hidden from app lists, so it cannot be in the app directory.' };
    case 'restricted': return { tone, label, detail: 'Each person needs an entry grant for this app, so it cannot be in the app directory.' };
    case 'inactive': return { tone, label, detail: listing.listed ? 'You chose to list this app. It is not shown while the app is not active.'
      : 'You can list this app once it is active.' };
    case 'protected': return { tone, label, detail: 'AccessLobby’s own services are not listed.' };
    default: return { tone, label, detail: listing.changedAutomatically
      ? 'The listing was turned off because the app’s owner or its entry settings changed. Choose again if you want it listed.'
      : 'Only signed-in people can see this app in their app list.' };
  }
}

export const applicationListingNotices: Record<string, string> = {
  listed: 'Saved. The app is in the app directory now.',
  saved: 'Saved. The app is not in the app directory.',
  unchanged: 'Nothing changed: these details were already saved.',
  application_description_required: 'Write a short description first. The app directory shows it under the app’s name.',
  invalid_application_description: 'Use 10 to 280 characters of plain text for the short description. Nothing was saved.',
  stale_application_listing: 'Someone changed these details after the page loaded. Review them and make your change again.',
  application_listing_hidden: 'A hidden app cannot be listed publicly. Nothing was saved.',
  application_listing_restricted: 'An app that needs entry grants cannot be listed publicly. Nothing was saved.',
  application_listing_inactive: 'Only an active app can be listed publicly. Nothing was saved.',
  application_listing_unavailable: 'A cancelled request has no listing. Resubmit it first.',
  protected_application: 'AccessLobby’s own services are not listed.',
  application_not_found: 'This app is unavailable.',
  long_accepted: 'Saved. The long description is yours now, and the “Written by AI” label is gone.',
  long_saved: 'Saved. The long description now shows your words.',
  long_removed: 'The long description is removed. The short description stays.',
  invalid_long_description: 'Use 40 to 4,000 characters of plain text for the long description. Nothing was saved.',
  stale_long_description: 'The long description changed after the page loaded. Read it and make your change again.',
  unavailable: 'The result could not be confirmed. Check the details below before trying again.',
};
export const listingNoticeSucceeded = (key: string) => ['listed', 'saved', 'unchanged', 'long_accepted', 'long_saved', 'long_removed'].includes(key);

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

type Change = { path: string; body: object; confirm: (saved: ApplicationListing) => string | null };
/** One owner form: checks the request, sends one change and reports only what the answer confirms. */
async function ownerChange(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies,
  fields: (form: URLSearchParams) => readonly string[], change: (form: URLSearchParams, id: string) => Change | null) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/listing`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  // 4,000 characters can take 48,000 bytes in a form.
  const form = await boundedForm(request, 50_000);
  const keys = form ? fields(form) : [];
  if (!form || keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key))) return error('Invalid listing change', 400);
  const wanted = change(form, id);
  if (!wanted) return error('Invalid listing change', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(wanted.path, { method: 'POST', body: wanted.body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null);
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && typeof result.changed === 'boolean') {
      // Only the exact change asked for is reported as saved.
      const saved = parseApplicationListing(result), confirmed = saved?.application.id === id ? wanted.confirm(saved) : null;
      if (confirmed) notice = result.changed ? confirmed : 'unchanged';
    } else if (!response.ok && Object.hasOwn(applicationListingNotices, code)) notice = code;
    else if (response.status === 403) return error('Current account access required', 403);
  } catch { /* A lost response does not say whether the change committed. */ }
  return new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin).href } });
}

export function handleListingChange(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  return ownerChange(request, expectedOrigin, appId, dependencies, () => ['description', 'listed', 'expectedVersion'], (form, id) => {
    const description = plainDescription(form.get('description')!) || null, listed = form.get('listed') === 'true', expectedVersion = form.get('expectedVersion');
    if (!['true', 'false'].includes(form.get('listed')!) || !version(expectedVersion)) return null;
    return { path: `/v1/applications/${id}/listing`, body: { description, listed, expectedVersion },
      confirm: saved => saved.listing.listed !== listed || saved.listing.description !== description ? null : saved.listing.shown ? 'listed' : 'saved' };
  });
}

/** The same paragraphs the API stores. */
export const plainLongDescription = (value: string) => value.normalize('NFC').split(/(?:\r?\n[^\S\n]*){2,}/)
  .map(paragraph => paragraph.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');

/** The owner accepts the AI's text as it is, or saves their own. Both end the "Written by AI" label. */
export function handleLongDescriptionChange(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  return ownerChange(request, expectedOrigin, appId, dependencies,
    form => form.get('action') === 'accept' ? ['action', 'expectedVersion'] : ['action', 'text', 'expectedVersion'], (form, id) => {
    const action = form.get('action'), text = plainLongDescription(form.get('text') ?? '') || null, expectedVersion = form.get('expectedVersion');
    if (!['accept', 'save'].includes(action!) || !version(expectedVersion)) return null;
    return { path: `/v1/applications/${id}/long-description`, body: action === 'accept' ? { action, expectedVersion } : { action, text, expectedVersion },
      confirm: ({ longDescription: saved }) => saved.origin === 'ai' || saved.origin === null || (action === 'save' ? saved.text !== text : saved.origin !== 'accepted') ? null
        : saved.origin === 'accepted' ? 'long_accepted' : saved.text === null ? 'long_removed' : 'long_saved' };
  });
}
