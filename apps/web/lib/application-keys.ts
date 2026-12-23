import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** DEV-003: the public keys an app proves itself with. A private key never comes here. */
export const applicationKeysContract = 'accesslobby.application-keys.v0.1';
export type ApplicationKey = { id: string; keyId: string; algorithm: 'ES256' | 'RS256'; addedAt: string; addedByCurrentManager: boolean };
const problems = ['sign_in_service_unavailable', 'sign_in_settings_differ', 'administrator_secret_in_use'] as const;
export type ApplicationKeys = { application: { id: string; clientId: string; name: string }; revision: number; required: boolean; state: 'in_place' | 'waiting';
  problem: typeof problems[number] | null; canChange: boolean; maximumKeys: number; keys: ApplicationKey[] };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function parseApplicationKeys(value: unknown, applicationId: string): ApplicationKeys | null {
  if (!record(value) || value.contract !== applicationKeysContract || !record(value.application) || !Array.isArray(value.keys) ||
      !adminUuid(value.application.id) || value.application.id.toLowerCase() !== applicationId.toLowerCase() ||
      typeof value.application.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(value.application.clientId) ||
      typeof value.application.name !== 'string' || value.application.name.length < 2 || value.application.name.length > 120 ||
      !whole(value.revision) || !whole(value.maximumKeys) || value.keys.length > value.maximumKeys || typeof value.required !== 'boolean' || typeof value.canChange !== 'boolean' ||
      !(value.state === 'in_place' || value.state === 'waiting') || !(value.problem === null || problems.includes(value.problem as typeof problems[number]))) return null;
  const keys: ApplicationKey[] = [];
  for (const key of value.keys as unknown[]) {
    if (!record(key) || !adminUuid(key.id) || typeof key.keyId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key.keyId) ||
        !(key.algorithm === 'ES256' || key.algorithm === 'RS256') || typeof key.addedAt !== 'string' || !Number.isFinite(Date.parse(key.addedAt)) ||
        typeof key.addedByCurrentManager !== 'boolean') return null;
    keys.push({ id: key.id, keyId: key.keyId, algorithm: key.algorithm, addedAt: key.addedAt, addedByCurrentManager: key.addedByCurrentManager });
  }
  const { id, clientId, name } = value.application;
  return { application: { id, clientId, name }, revision: value.revision, required: value.required, state: value.state, problem: value.problem as ApplicationKeys['problem'],
    canChange: value.canChange, maximumKeys: value.maximumKeys, keys };
}

export const applicationKeyProblems: Record<NonNullable<ApplicationKeys['problem']>, string> = {
  sign_in_service_unavailable: 'The sign-in service could not be reached. We keep trying; nothing has changed for people signing in.',
  sign_in_settings_differ: 'This app’s sign-in settings differ from its registration, so nothing was changed. Contact support.',
  administrator_secret_in_use: 'An AccessLobby administrator has set a secret for this app, so nothing was changed. Contact support to move it to keys.',
};

export const applicationKeyNotices: Record<string, string> = {
  added: 'Key saved. It is ready when the status below says “In place”.',
  removed: 'Key removed. It stops working when the status below says “In place”.',
  required: 'Saved. Your app must use a key when the status below says “In place”.',
  optional: 'Saved. Your app can sign people in without a key when the status below says “In place”.',
  application_key_is_private: 'That was a private key, so we did not save it. Treat it as leaked: make a new pair and paste only the public key.',
  invalid_application_key: 'That is not a public key we can use. Paste the whole public key: P-256, or RSA with at least 2048 bits.',
  application_key_limit: 'An app can have two keys at a time. Remove one first.',
  application_key_used: 'That key has been registered before. Make a new pair.',
  application_key_last: 'Your app must use a key and this is its only one. Add another first, or stop requiring keys.',
  application_key_not_ready: 'The last change is not in place yet. Wait until the status below says “In place”, then try again.',
  application_key_not_found: 'That key was already removed.',
  application_keys_changed: 'Someone changed these keys after the page loaded. Check them and try again.',
  application_keys_unavailable: 'Keys can be changed only while the app is active.',
  unavailable: 'The result could not be confirmed. Check the keys below before trying again.',
};
export const applicationKeySuccesses = ['added', 'removed', 'required', 'optional'];

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** Every form on the keys page. Each names the revision the person was looking at. */
export async function handleApplicationKeyChange(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const id = appId.toLowerCase(), page = `/apps/manage/${id}/keys`;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const form = await boundedForm(request), field = (name: string) => form?.getAll(name).length === 1 ? form.get(name)! : '';
  const intent = field('intent'), revision = field('expectedRevision');
  const extra = intent === 'add' ? ['publicKey'] : intent === 'remove' ? ['keyId'] : [];
  if (!form || !['add', 'remove', 'require', 'allow-none'].includes(intent) || !/^\d{1,9}$/.test(revision) ||
      [...form.keys()].sort().join() !== ['intent', 'expectedRevision', ...extra].sort().join() || (intent === 'remove' && !adminUuid(field('keyId')))) {
    return error('Invalid key change', 400);
  }
  const expectedRevision = Number(revision), base = `/v1/applications/${id}`;
  const [path, body, done] = intent === 'add' ? [`${base}/keys`, { publicKey: field('publicKey'), expectedRevision }, 'added'] as const
    : intent === 'remove' ? [`${base}/keys/${field('keyId').toLowerCase()}/remove`, { expectedRevision }, 'removed'] as const
    : [`${base}/key-requirement`, { required: intent === 'require', expectedRevision }, intent === 'require' ? 'required' : 'optional'] as const;
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(path, { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const result: unknown = await response.json().catch(() => null);
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (response.ok && parseApplicationKeys(result, id)) notice = done;
    else if (!response.ok && Object.hasOwn(applicationKeyNotices, code)) notice = code;
    else if (response.status === 403) return error('Current account access required', 403);
    else if (response.status === 404) return error('Application unavailable', 404);
  } catch { /* A lost response does not say whether the change was saved. */ }
  return new Response(null, { status: 303, headers: { ...headers, location: new URL(`${page}?notice=${notice}`, expectedOrigin).href } });
}
