import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { isApplicationCategory, knownCategory } from './application-categories';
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
/** An organization's public name and address in the directory (DIR-004). */
export type DirectoryOwner = { id: string; name: string };
/** Undefined for an answer that cannot be right; null when the app names no listed organization. */
export const directoryOwner = (value: unknown): DirectoryOwner | null | undefined => value === null || value === undefined ? null
  : record(value) && adminUuid(value.id) && appName(value.name) ? { id: value.id.toLowerCase(), name: value.name } : undefined;

export type DirectoryApplication = { clientId: string; name: string; description: string; category: string | null; signupOpen: boolean; logo: boolean; launchUrl: string | null };

export function parseDirectoryApplication(app: unknown): DirectoryApplication | null {
  return !record(app) || typeof app.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(app.clientId) || !appName(app.name) ||
    !validDescription(app.description) || typeof app.signupOpen !== 'boolean' || typeof app.logo !== 'boolean' ? null
    : { clientId: app.clientId, name: app.name, description: app.description, category: knownCategory(app.category), signupOpen: app.signupOpen, logo: app.logo,
      launchUrl: safeApplicationLaunchUrl(app.launchUrl) };
}

/** DIR-005. The description is what someone hears who cannot see the picture. */
export type ApplicationPicture = { id: string; description: string; width: number; height: number };
const side = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 4096;
export function parsePictures(value: unknown): ApplicationPicture[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const pictures = value.map(item => !record(item) || !adminUuid(item.id) || !validDescription(item.description) || !side(item.width) || !side(item.height) ? null
    : { id: item.id.toLowerCase(), description: item.description, width: item.width, height: item.height });
  return pictures.includes(null) ? null : pictures as ApplicationPicture[];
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

/** An app with the listed organization behind it, if any. */
export type DirectoryApplicationResult = DirectoryApplication & { organization: DirectoryOwner | null };
export function parseApplicationResult(value: unknown): DirectoryApplicationResult | null {
  const app = parseDirectoryApplication(value), organization = record(value) ? directoryOwner(value.organization) : undefined;
  return app && organization !== undefined ? { ...app, organization } : null;
}
export type DirectoryApplicationDetail = DirectoryApplicationResult & { pictures: ApplicationPicture[]; related: DirectoryApplicationResult[];
  longDescription: { text: string; writtenByAi: boolean; sources: DescriptionSource[] } | null };
export function parseDirectoryApplicationDetail(value: unknown, clientId: string): DirectoryApplicationDetail | null {
  if (!record(value) || value.contract !== applicationDirectoryContract || !record(value.application)) return null;
  const found = parseApplicationResult(value.application), long = value.application.longDescription;
  if (!found || found.clientId !== clientId) return null;
  // Extras never take the app's page away: what cannot be read is left out.
  const related = Array.isArray(value.application.related) ? value.application.related.slice(0, 8).map(parseApplicationResult).filter(item => item !== null) : [];
  const app = { ...found, pictures: parsePictures(value.application.pictures) ?? [], related };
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
    const response = await directoryResponse({ open: '/v1/public/applications', own: '/v1/applications/directory' }, `/${clientId}`, signedIn, fetcher);
    if (response === 'sign_in') return response;
    if (response?.status === 404) return 'missing';
    return response?.ok ? parseDirectoryApplicationDetail(await response.json(), clientId) ?? 'unavailable' : 'unavailable';
  } catch { return 'unavailable'; }
}

/** Reads with the person's session, or gives null when nobody is signed in. */
export type SignedInRead = (path: string) => Promise<Response | null>;
/** The anonymous answer. Only when operators keep the directory for signed-in people does the person's own session ask again. */
export async function directoryResponse(base: { open: string; own: string }, path: string, signedIn: SignedInRead, fetcher: typeof fetch): Promise<Response | 'sign_in' | null> {
  const response = await fetcher(`${process.env.API_INTERNAL_URL}${base.open}${path}`,
    { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000) });
  if (response.status !== 403) return response;
  const refusal: unknown = await response.json();
  if (!record(refusal) || refusal.error !== 'directory_sign_in_required') return null;
  const own = await signedIn(`${base.own}${path}`);
  return !own || own.status === 401 ? 'sign_in' : own;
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
  listing: { description: string | null; category: string | null; listed: boolean; shown: boolean; openToEveryone: boolean; block: ListingBlock | null; version: string;
    changedAt: string | null; changedAutomatically: boolean };
  longDescription: OwnerLongDescription;
  pictures: { items: ApplicationPicture[]; limit: number; blocked: boolean };
  canChange: boolean;
};
const version = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value);

export function parseApplicationListing(value: unknown): ApplicationListing | null {
  if (!record(value) || value.contract !== applicationListingContract || !record(value.application) || !record(value.listing) ||
      typeof value.canChange !== 'boolean') return null;
  const app = value.application, l = value.listing, longDescription = ownerLongDescription(value.longDescription);
  const kept = value.pictures, items = record(kept) ? parsePictures(kept.items) : null;
  if (!longDescription || !record(kept) || !items || !Number.isInteger(kept.limit) || (kept.limit as number) < 1 || typeof kept.blocked !== 'boolean') return null;
  if (!adminUuid(app.id) || !appName(app.name) || !['requested', 'active', 'suspended', 'cancelled'].includes(String(app.status)) ||
      !(l.description === null || validDescription(l.description)) || typeof l.listed !== 'boolean' || typeof l.shown !== 'boolean' ||
      typeof l.openToEveryone !== 'boolean' ||
      !(l.block === null || blocks.includes(l.block as ListingBlock)) || !version(l.version) || typeof l.changedAutomatically !== 'boolean' ||
      !(l.changedAt === null || (typeof l.changedAt === 'string' && Number.isFinite(Date.parse(l.changedAt)))) ||
      // Being shown is never claimed against the reasons that prevent it.
      l.shown !== (l.listed && l.block === null) || (l.listed && l.description === null)) return null;
  return { application: { id: app.id.toLowerCase(), name: app.name, status: app.status as ApplicationListing['application']['status'] },
    listing: { description: l.description as string | null, category: knownCategory(l.category), listed: l.listed, shown: l.shown, openToEveryone: l.openToEveryone, block: l.block as ListingBlock | null,
      version: l.version, changedAt: l.changedAt as string | null, changedAutomatically: l.changedAutomatically }, longDescription,
    pictures: { items, limit: kept.limit as number, blocked: kept.blocked }, canChange: value.canChange };
}

/** Who finds the app in the directory now, and why. */
export function listingState({ listing }: ApplicationListing): { tone: 'success' | 'neutral' | 'warning'; label: string; detail: string } {
  if (listing.shown) return listing.openToEveryone
    ? { tone: 'success', label: 'Public', detail: 'Anyone can find this app in the public directory without signing in.' }
    : { tone: 'success', label: 'Listed', detail: 'Signed-in people can find this app in the public directory. AccessLobby has closed the directory to visitors who are not signed in.' };
  const tone = listing.listed ? 'warning' as const : 'neutral' as const, label = 'Not listed';
  switch (listing.block) {
    case 'hidden': return { tone, label, detail: 'This app is hidden from app lists, so it cannot be in the public directory.' };
    case 'restricted': return { tone, label, detail: 'Each person needs an entry grant for this app, so it cannot be in the public directory.' };
    case 'inactive': return { tone, label, detail: listing.listed ? 'You chose to list this app. It is not shown while the app is not active.'
      : 'You can list this app once it is active.' };
    case 'protected': return { tone, label, detail: 'AccessLobby’s own services are not listed.' };
    default: return { tone, label, detail: listing.changedAutomatically
      ? 'The listing was turned off because the app’s owner or its entry settings changed. Choose again if you want it listed.'
      : 'Only signed-in people can see this app in their app list.' };
  }
}

export const applicationListingNotices: Record<string, string> = {
  listed: 'Saved. The app is in the public directory now.',
  saved: 'Saved. The app is not in the public directory.',
  unchanged: 'Nothing changed: these details were already saved.',
  application_description_required: 'Write a short description first. The public directory shows it under the app’s name.',
  invalid_application_description: 'Use 10 to 280 characters of plain text for the short description. Nothing was saved.',
  stale_application_listing: 'Someone changed these details after you opened the page, so your change was not saved. The details below are the current ones. Make your change again if it is still needed.',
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
  stale_long_description: 'The long description changed after the page loaded. Nothing was saved. Read it and make your change again.',
  picture_added: 'Saved. The picture is on your app’s page whenever the app is listed.',
  picture_removed: 'The picture is removed. Copies people already opened can stay for about five minutes.',
  invalid_application_picture: 'Choose a PNG or JPEG picture of at most 256 KB. Nothing was saved.',
  invalid_application_picture_size: 'Use a picture of 320 to 2,048 pixels on each side, and no more than three times as long as it is wide. Nothing was saved.',
  application_picture_turned: 'This photo was saved lying on its side. Open it, turn it upright, save it again and add it. Nothing was saved.',
  invalid_application_picture_description: 'Say in 10 to 280 characters of plain text what the picture shows. Nothing was saved.',
  application_pictures_full: 'Your app has the most pictures it can have. Remove one first.',
  application_pictures_blocked: 'AccessLobby took this app’s pictures down, so new ones cannot be added now. Nothing was saved.',
  application_picture_not_found: 'That picture is already gone.',
  invalid_application_listing: 'Check the category and try again. Nothing was saved.',
  unavailable: 'The result could not be confirmed. Check the details below before trying again.',
};
export const listingNoticeSucceeded = (key: string) => ['listed', 'saved', 'unchanged', 'long_accepted', 'long_saved', 'long_removed', 'picture_added', 'picture_removed'].includes(key);

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
export type OwnerDependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body?: object }) => Promise<Response> };

type Change = { path: string; method?: 'POST' | 'DELETE'; body?: object; confirm: (saved: ApplicationListing) => string | null };
type OwnerPage = { id: string; page: string; expectedOrigin: string; dependencies: OwnerDependencies };
export const listingResult = ({ page, expectedOrigin }: OwnerPage, notice: string) => new Response(null, { status: 303,
  headers: { ...headers, location: new URL(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin).href } });
export const invalidListingChange = () => error('Invalid listing change', 400);

/** Before the form is read: this site's own page, a real address and a signed-in person. */
export async function ownerPage(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies): Promise<OwnerPage | Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/listing`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  return signedIn ? { id, page, expectedOrigin, dependencies } : actionNotSavedRedirect(page, expectedOrigin);
}
/** Sends one change and reports only what the answer confirms. */
export async function sendOwnerChange(owner: OwnerPage, wanted: Change): Promise<Response> {
  let notice = 'unavailable';
  try {
    const response = await owner.dependencies.api(wanted.path, { method: wanted.method ?? 'POST', ...(wanted.body ? { body: wanted.body } : {}) });
    if (response.status === 401) return actionNotSavedRedirect(owner.page, owner.expectedOrigin);
    const result: unknown = await response.json().catch(() => null);
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && typeof result.changed === 'boolean') {
      // Only the exact change asked for is reported as saved.
      const saved = parseApplicationListing(result), confirmed = saved?.application.id === owner.id ? wanted.confirm(saved) : null;
      if (confirmed) notice = result.changed ? confirmed : 'unchanged';
    } else if (!response.ok && Object.hasOwn(applicationListingNotices, code)) notice = code;
    else if (response.status === 403) return error('Current account access required', 403);
  } catch { /* A lost response does not say whether the change committed. */ }
  return listingResult(owner, notice);
}
/** One owner form with text fields only. */
export async function ownerChange(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies,
  fields: (form: URLSearchParams) => readonly string[], change: (form: URLSearchParams, id: string) => Change | null) {
  const owner = await ownerPage(request, expectedOrigin, appId, dependencies);
  if (owner instanceof Response) return owner;
  // 4,000 characters can take 48,000 bytes in a form.
  const form = await boundedForm(request, 50_000);
  const keys = form ? fields(form) : [];
  if (!form || keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key))) return invalidListingChange();
  const wanted = change(form, owner.id);
  return wanted ? sendOwnerChange(owner, wanted) : invalidListingChange();
}

export function handleListingChange(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies) {
  return ownerChange(request, expectedOrigin, appId, dependencies,
    // A page opened before categories existed sends none, and the API then keeps the current one.
    form => ['description', 'listed', 'expectedVersion', ...(form.has('category') ? ['category'] : [])], (form, id) => {
    const description = plainDescription(form.get('description')!) || null, listed = form.get('listed') === 'true', expectedVersion = form.get('expectedVersion');
    const category = form.has('category') ? form.get('category') || null : undefined;
    if (!['true', 'false'].includes(form.get('listed')!) || !version(expectedVersion) || (category && !isApplicationCategory(category))) return null;
    return { path: `/v1/applications/${id}/listing`, body: { description, listed, expectedVersion, ...(category === undefined ? {} : { category }) },
      confirm: saved => saved.listing.listed !== listed || saved.listing.description !== description || (category !== undefined && saved.listing.category !== category) ? null : saved.listing.shown ? 'listed' : 'saved' };
  });
}

/** The same paragraphs the API stores. */
export const plainLongDescription = (value: string) => value.normalize('NFC').split(/(?:\r?\n[^\S\n]*){2,}/)
  .map(paragraph => paragraph.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');

/** The owner accepts the AI's text as it is, or saves their own. Both end the "Written by AI" label. */
export function handleLongDescriptionChange(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies) {
  return ownerChange(request, expectedOrigin, appId, dependencies,
    form => form.get('action') === 'accept' ? ['action', 'expectedVersion'] : ['action', 'text', 'expectedVersion'], (form, id) => {
    const action = form.get('action'), text = plainLongDescription(form.get('text') ?? '') || null, expectedVersion = form.get('expectedVersion');
    if (!['accept', 'save'].includes(action!) || !version(expectedVersion)) return null;
    return { path: `/v1/applications/${id}/long-description`, body: action === 'accept' ? { action, expectedVersion } : { action, text, expectedVersion },
      confirm: ({ longDescription: saved }) => saved.origin === 'ai' || saved.origin === null || (action === 'save' ? saved.text !== text : saved.origin !== 'accepted') ? null
        : saved.origin === 'accepted' ? 'long_accepted' : saved.text === null ? 'long_removed' : 'long_saved' };
  });
}
