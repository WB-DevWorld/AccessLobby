import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** TST-001: an app that works at once and only on the maker's own computer. */
export const testApplicationsContract = 'accesslobby.test-applications.v0.1';
export const testApplicationsPath = '/apps/manage/tests';
const states = ['preparing', 'delayed', 'ready', 'paused'] as const;
export type TestApplication = { id: string; clientId: string; name: string; redirectUri: string; logoutUri: string; createdAt: string; state: typeof states[number] };
export type TestApplications = { limit: number; tests: TestApplication[] };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const local = (value: unknown): value is string => text(value, 2048) && /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\//.test(value);

export function parseTestApplications(value: unknown): TestApplications | null {
  if (!record(value) || value.contract !== testApplicationsContract || !Number.isSafeInteger(value.limit) || !Array.isArray(value.tests)) return null;
  const tests: TestApplication[] = [];
  for (const item of value.tests as unknown[]) {
    if (!record(item) || !adminUuid(item.id) || !text(item.clientId, 80) || !text(item.name, 120) || !local(item.redirectUri) || !local(item.logoutUri) ||
        !text(item.createdAt, 40) || !Number.isFinite(Date.parse(item.createdAt)) || !states.includes(item.state as TestApplication['state'])) return null;
    tests.push({ id: item.id, clientId: item.clientId, name: item.name, redirectUri: item.redirectUri, logoutUri: item.logoutUri, createdAt: item.createdAt,
      state: item.state as TestApplication['state'] });
  }
  return { limit: value.limit as number, tests };
}

export const testApplicationStates: Record<TestApplication['state'], { label: string; tone: 'success' | 'warning' | 'neutral'; detail: string }> = {
  preparing: { label: 'Getting ready', tone: 'neutral', detail: 'This usually takes less than a minute. Copy the settings now and refresh this page.' },
  delayed: { label: 'Taking longer', tone: 'warning', detail: 'The sign-in service has not answered yet. We keep trying; you need to do nothing.' },
  ready: { label: 'Ready', tone: 'success', detail: 'Start your app on this computer and sign in to it.' },
  paused: { label: 'Paused', tone: 'warning', detail: 'An AccessLobby administrator paused this test app. Contact support if you need it.' },
};

export const testApplicationNotices: Record<string, string> = {
  created: 'Test app made. Copy its settings into your app.',
  ended: 'Test app ended. It can no longer sign anyone in.',
  invalid_application_name: 'Use a name of 2 to 100 characters.',
  invalid_application_url: 'Use a full address on your own computer, such as http://localhost:3000/callback, without a question mark or #.',
  test_address_not_local: 'A test app works only on your own computer. Use an address that starts with http://localhost or http://127.0.0.1.',
  too_many_test_applications: 'You have five test apps. End one before you make another.',
  test_applications_today: 'You made ten test apps today. Try again tomorrow, or use one you have.',
  application_not_found: 'That test app is no longer there.',
  unavailable: 'The result could not be confirmed. Check the list below before trying again.',
};

/** The settings as an app's configuration file wants them. None of them is secret. */
export const testApplicationSettings = (app: TestApplication, service: { issuer: string; api: string }) =>
  `OIDC_ISSUER=${service.issuer}\nOIDC_CLIENT_ID=${app.clientId}\nOIDC_REDIRECT_URI=${app.redirectUri}\nOIDC_POST_LOGOUT_REDIRECT_URI=${app.logoutUri}\nACCESSLOBBY_API=${service.api}`;

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

export async function handleTestApplicationChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(testApplicationsPath, expectedOrigin);
  const form = await boundedForm(request), fields = form && [...form.keys()].sort().join(), get = (name: string) => form?.get(name)?.trim() ?? '';
  const create = fields === 'intent,name,redirectUri' && get('intent') === 'create';
  const end = fields === 'applicationId,intent' && get('intent') === 'end' && adminUuid(get('applicationId'));
  if (!create && !end) return error('Invalid test app change', 400);
  const back = (notice: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${testApplicationsPath}?notice=${notice}`, expectedOrigin).href } });
  try {
    const response = await dependencies.api(create ? '/v1/application-tests' : `/v1/application-tests/${get('applicationId').toLowerCase()}/end`,
      { method: 'POST', body: create ? { name: get('name'), redirectUri: get('redirectUri') } : {} });
    if (response.status === 401) return actionNotSavedRedirect(testApplicationsPath, expectedOrigin);
    const result: unknown = await response.json().catch(() => null), code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && record(result) && result.contract === testApplicationsContract) return back(create ? 'created' : 'ended');
    if (!response.ok && !['created', 'ended'].includes(code) && Object.hasOwn(testApplicationNotices, code)) return back(code);
    if (response.status === 403) return error('Current account access required', 403);
  } catch { /* A lost response does not say whether the change was saved. */ }
  return back('unavailable');
}
