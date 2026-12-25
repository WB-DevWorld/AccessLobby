import { adminUuid } from './admin-model';
import { applicationListingNotices, directoryResponse, invalidListingChange, listingResult, ownerChange, ownerPage, parsePictures, plainDescription, sendOwnerChange,
  type ApplicationPicture, type OwnerDependencies, type SignedInRead } from './application-directory';
import { imageFormBody } from './application-logo';
import { actionNotSavedRedirect } from './auth-return';
import { operatorStepUpDenied, operatorStepUpRedirect } from './operator-step-up-remedy';
import { validPersonReference } from './person-controls-model';
import { error, exactFields, gate, redirect, type Dependencies as OperatorDependencies } from './platform-governance-action';

/** DIR-005: the pictures on an app's directory page. The API checks every picture and rebuilds it without its hidden details. */
export const applicationPicturesContract = 'accesslobby.application-pictures.v0.1';
export const maximumPictureBytes = 262_144;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export async function handleAddPicture(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies) {
  const owner = await ownerPage(request, expectedOrigin, appId, dependencies);
  if (owner instanceof Response) return owner;
  const form = await imageFormBody(request), keys = ['picture', 'description'];
  if (!form) return listingResult(owner, 'invalid_application_picture');
  if (keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key))) return invalidListingChange();
  const file = form.get('picture'), words = form.get('description');
  if (typeof words !== 'string') return invalidListingChange();
  if (!(file instanceof File) || !file.size || file.size > maximumPictureBytes) return listingResult(owner, 'invalid_application_picture');
  const description = plainDescription(words), image = Buffer.from(await file.arrayBuffer()).toString('base64');
  return sendOwnerChange(owner, { path: `/v1/applications/${owner.id}/pictures`, body: { image, description },
    confirm: saved => saved.pictures.items.some(item => item.description === description) ? 'picture_added' : null });
}

export function handleRemovePicture(request: Request, expectedOrigin: string, appId: string, dependencies: OwnerDependencies) {
  return ownerChange(request, expectedOrigin, appId, dependencies, () => ['picture'], (form, id) => {
    const picture = form.get('picture');
    return !adminUuid(picture) ? null : { path: `/v1/applications/${id}/pictures/${picture.toLowerCase()}`, method: 'DELETE',
      confirm: saved => saved.pictures.items.some(item => item.id === picture.toLowerCase()) ? null : 'picture_removed' };
  });
}

const nothing = (status: number) => new Response(null, { status, headers: { 'cache-control': 'private, no-store, max-age=0' } });
/** Passes on only the two picture types that the API stores. */
async function picture(response: Response, cache = 'private, no-store, max-age=0'): Promise<Response> {
  const type = response.headers.get('content-type') ?? '';
  if (response.status === 401 || response.status === 403 || response.status === 404) return nothing(404);
  return !response.ok || !['image/png', 'image/jpeg'].includes(type) ? nothing(503)
    : new Response(await response.arrayBuffer(), { headers: { 'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff' } });
}
/** For anyone, on this website's own address, so no other site learns who reads the directory. */
export async function publishedPicture(id: string, signedIn: SignedInRead, fetcher: typeof fetch = fetch): Promise<Response> {
  if (!adminUuid(id)) return nothing(404);
  let own = false;
  try {
    const response = await directoryResponse({ open: '/v1/public/directory', own: '/v1/directory' }, `/pictures/${id.toLowerCase()}`,
      path => { own = true; return signedIn(path); }, fetcher);
    // A picture that only signed-in people may see is never kept where others could find it.
    return response === 'sign_in' ? nothing(404) : response ? await picture(response, own ? undefined : 'public, max-age=300') : nothing(503);
  } catch { return nothing(503); }
}
/** For the owner or an operator, also before the app is listed or after the pictures were taken down. */
export async function privatePicture(base: '/v1/applications' | '/v1/admin/applications', appId: string, id: string, api: (path: string) => Promise<Response>): Promise<Response> {
  if (!adminUuid(appId) || !adminUuid(id)) return nothing(404);
  try { return await picture(await api(`${base}/${appId.toLowerCase()}/pictures/${id.toLowerCase()}`)); }
  catch (problem) { return nothing(problem instanceof Error && problem.message === 'signed_out' ? 404 : 503); }
}

export type OperatorPictures = { application: { id: string; name: string }; blocked: boolean; pictures: ApplicationPicture[]; canChange: boolean };
export function parseOperatorPictures(value: unknown): OperatorPictures | null {
  if (!record(value) || value.contract !== applicationPicturesContract || !record(value.application)) return null;
  const { id, name } = value.application, pictures = parsePictures(value.pictures);
  return !adminUuid(id) || typeof name !== 'string' || !name || name.length > 120 || typeof value.blocked !== 'boolean' || typeof value.canChange !== 'boolean' || !pictures ? null
    : { application: { id: id.toLowerCase(), name }, blocked: value.blocked, pictures, canChange: value.canChange };
}

export const pictureDecisionNotices: Record<string, string> = {
  blocked: 'Saved. The pictures are off the app’s page, and the owner cannot add new ones until you allow it. Copies people already opened can stay for about five minutes.',
  allowed: 'Saved. The pictures below show again whenever the app is listed, and the owner can add new ones.',
  unchanged: 'Nothing changed: that is already the saved decision.',
  invalid_application_picture_decision: 'Check the change reference and try again.',
  protected_application: applicationListingNotices.protected_application!,
  application_not_found: applicationListingNotices.application_not_found!,
  unavailable: 'The result could not be confirmed. Reload the page before retrying.',
};
export async function handlePictureDecision(request: Request, expectedOrigin: string, appId: string, dependencies: OperatorDependencies) {
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/admin/applications/${id}/pictures`;
  const form = await gate(request, expectedOrigin, dependencies, page, access => access.capabilities.manageRegistration === true);
  if (form instanceof Response) return form;
  const blocked = form.get('blocked') === 'true', reference = form.get('reference')?.trim();
  if (!exactFields(form, ['blocked', 'reference']) || !['true', 'false'].includes(form.get('blocked')!) || !validPersonReference(reference)) return error('Invalid picture decision', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/applications/${id}/pictures`, { method: 'POST', body: { blocked, reference } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body: unknown = await response.json().catch(() => null), code = record(body) && typeof body.error === 'string' ? body.error : '';
    if (operatorStepUpDenied(response.status, body)) return operatorStepUpRedirect(page);
    const saved = parseOperatorPictures(body);
    if (response.ok && saved?.application.id === id && saved.blocked === blocked && record(body) && typeof body.changed === 'boolean') {
      notice = !body.changed ? 'unchanged' : blocked ? 'blocked' : 'allowed';
    } else if (!response.ok && Object.hasOwn(pictureDecisionNotices, code)) notice = code;
    else if (response.status === 403) return error('Application operator access required', 403);
  } catch { /* Uncertain; the page shows the current saved state. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
