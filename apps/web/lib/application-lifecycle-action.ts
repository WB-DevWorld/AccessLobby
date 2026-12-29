import { actionFailurePage } from './action-failure';
import { plainDescription } from './application-directory';
import { actionNotSavedRedirect } from './auth-return';
import { applicationLifecycleContract, applicationLifecycleNotices, lifecycleHash, lifecycleUuid } from './application-lifecycle';

type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body?: object }) => Promise<Response> };
const error = (text: string, status: number) => actionFailurePage(text, status, { 'cache-control': 'private, no-store, max-age=0' });
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { location: new URL(path, origin).href, 'cache-control': 'private, no-store, max-age=0' } });
const originalErrors = new Set(['invalid_application_url', 'application_origin_mismatch', 'application_path_mismatch', 'invalid_application_platform',
  'invalid_client_id', 'client_id_taken', 'too_many_application_requests', 'invalid_application_name', 'invalid_visibility', 'invalid_admission',
  'invalid_application_description', 'person_not_found', 'application_not_found', 'application_grants_unavailable', 'grant_not_found', 'origin_proof_missing',
  'origin_verification_unavailable', 'application_verification_unavailable', 'public_domain_required', 'managers_required']);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

async function form(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 32768) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size); let position = 0;
    for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; }
  finally { reader.releaseLock(); }
}

export async function handleApplicationAction(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); }
  catch { return error('Account access unavailable', 503); }
  const data = await form(request);
  if (!signedIn) {
    const appId = data?.getAll('applicationId');
    return actionNotSavedRedirect(appId?.length === 1 && lifecycleUuid(appId[0]?.trim()) ? `/apps/manage/${appId[0]!.trim().toLowerCase()}` : '/apps/manage', expectedOrigin);
  }
  if (!data || [...new Set(data.keys())].some(key => data.getAll(key).length !== 1)) return error('Invalid app action', 400);
  const value = (key: string) => data.get(key)?.trim() ?? '';
  const intent = value('intent'), appId = value('applicationId').toLowerCase(), personId = value('personId').toLowerCase();
  const lifecycle = ['edit', 'cancel', 'resubmit'].includes(intent);
  const keys = intent === 'request' ? ['intent', 'owner', 'name', 'description', 'clientId', 'platform', 'redirectUri', 'logoutUri', 'backchannelLogoutUri', 'visibility', 'admission'] :
    intent === 'verify' ? ['intent', 'applicationId'] : ['grant', 'revoke'].includes(intent) ? ['intent', 'applicationId', 'personId'] :
    lifecycle ? ['intent', 'applicationId', 'expectedConfigurationHash', 'reference', ...(intent === 'edit' ? ['name', 'platform', 'redirectUri', 'logoutUri', 'backchannelLogoutUri', 'visibility', 'admission'] : [])] : [];
  if (!keys.length || [...data.keys()].some(key => !keys.includes(key))) return error('Invalid app action', 400);
  let path: string, method = 'POST', body: object | undefined;
  // DIR-001: a page opened before descriptions existed does not send this field.
  const description = data.has('description') ? plainDescription(value('description')) : undefined;
  // OWN-001: "owner" is "me" (or absent, for older pages) or an organization ID.
  const owner = value('owner').toLowerCase(), organizationId = owner && owner !== 'me' ? owner : null;
  if (intent === 'request' && organizationId !== null && !lifecycleUuid(organizationId)) return error('Invalid app action', 400);
  if (intent === 'request') {
    path = '/v1/applications';
    body = { name: value('name'), clientId: value('clientId'), platform: value('platform') || 'web',
      redirectUri: value('redirectUri'), logoutUri: value('logoutUri'), backchannelLogoutUri: value('backchannelLogoutUri'),
      visibility: value('visibility'), admission: value('admission'),
      ...(description === undefined ? {} : { description }), ...(organizationId ? { organizationId } : {}) };
  } else if (intent === 'verify' && lifecycleUuid(appId)) path = `/v1/applications/${appId}/verify-origin`;
  else if (['grant', 'revoke'].includes(intent) && lifecycleUuid(appId) && lifecycleUuid(personId)) {
    path = `/v1/applications/${appId}/grants${intent === 'revoke' ? `/${personId}` : ''}`;
    if (intent === 'grant') body = { personId }; else method = 'DELETE';
  } else if (lifecycle && lifecycleUuid(appId) && lifecycleHash(value('expectedConfigurationHash')) && /^[A-Za-z0-9._:/-]{4,120}$/.test(value('reference'))) {
    path = `/v1/applications/${appId}${intent === 'edit' ? '' : `/${intent}`}`;
    method = intent === 'edit' ? 'PATCH' : 'POST';
    body = { expectedConfigurationHash: value('expectedConfigurationHash'), reference: value('reference'),
      ...(intent === 'edit' ? { name: value('name'), platform: value('platform'), redirectUri: value('redirectUri'),
        logoutUri: value('logoutUri'), backchannelLogoutUri: value('backchannelLogoutUri'), visibility: value('visibility'), admission: value('admission') } : {}) };
  } else return error('Invalid app action', 400);
  let notice = intent === 'request' ? 'requested' : intent === 'verify' ? 'verified' : intent === 'grant' ? 'granted' : intent === 'revoke' ? 'revoked' :
    intent === 'edit' ? 'edited' : intent === 'cancel' ? 'cancelled' : 'resubmitted';
  try {
    const response = await dependencies.api(path, { method, ...(body ? { body } : {}) });
    if (response.status === 401) return actionNotSavedRedirect(lifecycleUuid(appId) ? `/apps/manage/${appId}` : '/apps/manage', expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const result: unknown = await response.json().catch(() => null);
    if (!record(result)) notice = 'identity_unavailable';
    else if (!response.ok) notice = typeof result.error === 'string' && (originalErrors.has(result.error) || Object.hasOwn(applicationLifecycleNotices, result.error)) ? result.error : 'identity_unavailable';
    else if (intent === 'request') {
      // A transport success alone does not prove that this request was saved.
      // Bind every returned configuration field to the deliberate native form.
      if (!lifecycleUuid(result.id) || result.clientId !== value('clientId') || result.name !== value('name') ||
          result.platform !== (value('platform') || 'web') || result.visibility !== value('visibility') ||
          result.admission !== value('admission') || result.status !== 'requested' ||
          result.description !== description ||
          (result.organizationId ?? null) !== organizationId ||
          result.backchannelLogoutUri !== (value('backchannelLogoutUri') || null) ||
          result.originVerificationHost !== `_accesslobby-verify.${new URL(value('redirectUri')).hostname}` ||
          typeof result.originVerificationValue !== 'string' || !/^accesslobby-verify=[A-Za-z0-9_-]{43}$/.test(result.originVerificationValue)) notice = 'identity_unavailable';
    } else if (intent === 'verify') {
      if (result.applicationId !== appId || result.originVerified !== true || typeof result.originVerificationHost !== 'string' ||
          !result.originVerificationHost.startsWith('_accesslobby-verify.') || result.originVerificationHost.length <= 19 ||
          /[\x00-\x20\x7f]/.test(result.originVerificationHost)) notice = 'identity_unavailable';
    } else if (lifecycle) {
      if (result.contract !== applicationLifecycleContract || result.applicationId !== appId ||
          typeof result.status !== 'string' || !['requested', 'cancelled', 'active', 'suspended'].includes(result.status) ||
          !lifecycleHash(result.configurationHash) || typeof result.changed !== 'boolean') notice = 'identity_unavailable';
      else if (!result.changed) notice = 'unchanged';
      else if ((intent === 'cancel' && result.status !== 'cancelled') ||
          (intent === 'resubmit' && result.status !== 'requested') ||
          (intent === 'edit' && !['requested', 'cancelled'].includes(result.status))) notice = 'identity_unavailable';
    }
  } catch { notice = 'identity_unavailable'; }
  return redirect(lifecycle ? `/apps/manage/${appId}?notice=${encodeURIComponent(notice)}` : `/apps/manage?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
