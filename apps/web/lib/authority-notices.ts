import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** DLV-001: where AccessLobby tells an app that someone's access changed. */
export const authorityNoticeEndpointContract = 'accesslobby.authority-notice-endpoint.v0.1';
export type AuthorityNoticeSettings = { application: { id: string; name: string }; sending: boolean;
  address: { url: string; setAt: string } | null; deliveries: { waiting: number; delivered: number; stopped: number; lastProblem: string | null } };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const address = /^https:\/\/[^/?#@:\s]+(\/[^\s#]*)?$/;

export function parseAuthorityNoticeSettings(value: unknown, applicationId: string): AuthorityNoticeSettings | null {
  if (!record(value) || value.contract !== authorityNoticeEndpointContract || !record(value.application) || !record(value.deliveries) ||
      !adminUuid(value.application.id) || value.application.id.toLowerCase() !== applicationId.toLowerCase() ||
      typeof value.application.name !== 'string' || value.application.name.length < 2 || value.application.name.length > 120 ||
      typeof value.sending !== 'boolean') return null;
  const d = value.deliveries;
  if (!whole(d.waiting) || !whole(d.delivered) || !whole(d.stopped) || !(d.lastProblem === null || (typeof d.lastProblem === 'string' && /^[a-z_]{1,64}$/.test(d.lastProblem)))) return null;
  let saved: AuthorityNoticeSettings['address'] = null;
  if (value.address !== null) {
    const a = value.address;
    if (!record(a) || typeof a.url !== 'string' || a.url.length > 500 || !address.test(a.url) || typeof a.setAt !== 'string' || !Number.isFinite(Date.parse(a.setAt))) return null;
    saved = { url: a.url, setAt: a.setAt };
  }
  return { application: { id: value.application.id, name: value.application.name }, sending: value.sending, address: saved,
    deliveries: { waiting: d.waiting, delivered: d.delivered, stopped: d.stopped, lastProblem: d.lastProblem } };
}

/** Plain words for the reasons the sender records. */
export const authorityNoticeProblems: Record<string, string> = {
  no_address: 'There was no address to send to.',
  address_blocked: 'The address pointed to a private network, so nothing was sent.',
  address_gone: 'Your app answered that the address does not exist.',
  redirect_refused: 'Your app answered with a redirect. We do not follow redirects.',
  recipient_busy: 'Your app asked us to slow down.',
  recipient_error: 'Your app answered with an error.',
  recipient_timeout: 'Your app did not answer within 5 seconds.',
  recipient_unavailable: 'Your app could not be reached.',
};

export const authorityNoticeNotices: Record<string, string> = {
  saved: 'Address saved.',
  cleared: 'Address removed. Nothing more will be sent to your app.',
  invalid_notice_address: 'Use a public https address with no port, such as https://shop.example.com/accesslobby/notices.',
  application_not_active: 'An address can be set only while the app is active.',
  unavailable: 'The result could not be confirmed. Check the address below before trying again.',
};
export const authorityNoticeSuccesses = ['saved', 'cleared'];

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** Both forms on the notices page: save an address, or remove it. */
export async function handleAuthorityNoticeChange(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/notices`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await boundedForm(request), field = (name: string) => form?.getAll(name).length === 1 ? String(form.get(name)) : '';
  const intent = field('intent');
  const expected = intent === 'save' ? ['intent', 'url'] : ['intent'];
  if (!form || !['save', 'clear'].includes(intent) || [...form.keys()].sort().join() !== expected.join()) return error('Invalid address change', 400);
  const url = intent === 'save' ? field('url').trim() : null, done = intent === 'save' ? 'saved' : 'cleared';
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/applications/${id}/authority-notices`, { method: 'POST', body: { url } });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null);
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && parseAuthorityNoticeSettings(result, id)) notice = done;
    else if (!response.ok && Object.hasOwn(authorityNoticeNotices, code)) notice = code;
    else if (response.status === 403) return error('Current account access required', 403);
    else if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the change was saved. */ }
  return new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
}
