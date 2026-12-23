import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { lifecycleUuid } from './application-lifecycle';
import { actionNotSavedRedirect } from './auth-return';

/** DIR-003: adding and removing a favourite from the app list. */
export const applicationFavouriteContract = 'accesslobby.application-favourite.v0.1';
export const favouriteNotices: Record<string, string> = {
  added: 'Added to your favourites.',
  removed: 'Removed from your favourites.',
  gone: 'That app is no longer in your list, so it was not added.',
  unavailable: 'We could not confirm the change. Check your favourites below before trying again.',
};
export const favouriteNoticeSucceeded = (key: string) => key === 'added' || key === 'removed';

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, noStore);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...noStore, location: new URL(path, origin).href } });
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

export async function handleFavouriteChange(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect('/apps', origin);
  const form = await boundedForm(request, 2048);
  if (!form) return error('Invalid favourite request', 400);
  const keys = ['applicationId', 'favourite', 'q'], id = form.get('applicationId') ?? '', choice = form.get('favourite'), q = form.get('q') ?? '';
  if (keys.some(key => form.getAll(key).length !== 1) || Array.from(form.keys()).some(key => !keys.includes(key)) ||
      !lifecycleUuid(id) || !['true', 'false'].includes(choice!) || q.length > 80) return error('Invalid favourite request', 400);
  // Back to the same search, at the notice: the changed card may have moved.
  const back = (notice: string) => redirect(`/apps?${new URLSearchParams({ ...(q ? { q } : {}), favourite: notice })}`, origin);
  try {
    const favourite = choice === 'true';
    const response = await dependencies.api(`/v1/applications/${id.toLowerCase()}/favourite`, { method: 'POST', body: { favourite } });
    if (response.status === 401) return actionNotSavedRedirect('/apps', origin);
    if (response.status === 403) return error('Account unavailable', 403);
    if (response.status === 404) return back('gone');
    const saved = await response.json() as { contract?: unknown; applicationId?: unknown; favourite?: unknown };
    return back(response.status === 200 && saved.contract === applicationFavouriteContract && saved.applicationId === id.toLowerCase() &&
      saved.favourite === favourite ? favourite ? 'added' : 'removed' : 'unavailable');
  } catch { return back('unavailable'); }
}
