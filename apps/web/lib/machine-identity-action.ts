import { actionFailurePage } from './action-failure';
import type { AdminAccess } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { adminMachineIdentitiesContract, adminMachineNotices, machineId, machineIdentitiesContract, machineNotices, machineReference,
  parseAdminMachineIdentity, parseMachineIdentity } from './machine-identities';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from './operator-step-up-remedy';

type Api = (path: string, init: { method: string; body: object }) => Promise<Response>;
type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function formBody(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength; if (length > 16384) { await reader.cancel(); return null; } chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return [...new Set(form.keys())].every(key => form.getAll(key).length === 1) ? form : null;
  } catch { return null; } finally { reader.releaseLock(); }
}

/** Accepts the text people have: a PEM public key, or the same key as JSON. A private key is named, never passed on. */
export async function machineKeyFromText(text: string): Promise<{ key: object } | { problem: 'machine_key_is_private' | 'invalid_machine_key' }> {
  const value = text.trim();
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return { problem: 'machine_key_is_private' };
  try {
    if (value.startsWith('{')) {
      const jwk: unknown = JSON.parse(value);
      if (!record(jwk)) return { problem: 'invalid_machine_key' };
      return ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some(member => member in jwk) ? { problem: 'machine_key_is_private' } : { key: jwk };
    }
    const pem = /^-----BEGIN PUBLIC KEY-----\s([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----$/.exec(value);
    if (!pem) return { problem: 'invalid_machine_key' };
    const der = Uint8Array.from(atob(pem[1]!.replace(/\s/g, '')), character => character.charCodeAt(0));
    for (const algorithm of [{ name: 'ECDSA', namedCurve: 'P-256' }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }]) {
      try {
        const { kty, crv, x, y, n, e } = await crypto.subtle.exportKey('jwk', await crypto.subtle.importKey('spki', der, algorithm, true, ['verify']));
        return { key: kty === 'EC' ? { kty, crv, x, y } : { kty, n, e } };
      } catch { /* Try the other accepted kind. */ }
    }
  } catch { /* Not base64 or JSON. */ }
  return { problem: 'invalid_machine_key' };
}

const list = '/apps/manage/agents';
/** POST /apps/manage/agents/action: register, add a key, take responsibility or stop. */
export async function handleMachineIdentityAction(request: Request, expectedOrigin: string,
  dependencies: { hasSession: () => Promise<boolean>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  const form = await formBody(request), intent = form?.get('intent'), id = form?.get('id') ?? '';
  const page = intent !== 'create' && machineId(id) ? `${list}/${id}` : list;
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  if (!form || (intent !== 'create' && !machineId(id))) return error('Invalid agent action', 400);
  const names = [...form.keys()], only = (...allowed: string[]) => names.every(name => allowed.includes(name));
  const back = (notice: string, path = page) => redirect(`${path}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
  const version = Number(form.get('expectedVersion'));
  let path: string, body: object, done: string;
  if (intent === 'create') {
    const choices = names.filter(name => name.startsWith('app-')), owner = form.get('organizationId') ?? '';
    if (!only('intent', 'kind', 'name', 'purpose', 'days', 'organizationId', 'requestsApps', ...choices) || (owner && !machineId(owner)) ||
        choices.some(name => !machineId(name.slice(4)) || !['', 'read', 'write'].includes(form.get(name)!))) return error('Invalid agent action', 400);
    path = '/v1/machine-identities'; done = 'created';
    body = { kind: form.get('kind'), name: form.get('name'), purpose: form.get('purpose')?.replace(/\s+/g, ' '), days: Number(form.get('days')), organizationId: owner || null,
      applications: choices.filter(name => form.get(name)).map(name => ({ id: name.slice(4), access: form.get(name) })),
      ...(form.get('requestsApps') === 'yes' ? { requestsApps: true } : {}) };
  } else if (intent === 'key' && only('intent', 'id', 'expectedVersion', 'publicKey') && Number.isSafeInteger(version)) {
    const parsed = await machineKeyFromText(form.get('publicKey') ?? '');
    if ('problem' in parsed) return back(parsed.problem);
    path = `/v1/machine-identities/${id}/key`; body = { publicKey: parsed.key, expectedVersion: version }; done = 'key_set';
  } else if (intent === 'responsible' && only('intent', 'id', 'expectedVersion') && Number.isSafeInteger(version)) {
    path = `/v1/machine-identities/${id}/responsible-person`; body = { expectedVersion: version }; done = 'responsibility_taken';
  } else if (intent === 'ask-app' && only('intent', 'id', 'clientId', 'access')) {
    path = `/v1/machine-identities/${id}/app-requests`; body = { clientId: form.get('clientId')?.trim(), access: form.get('access') }; done = 'app_requested';
  } else if (intent === 'end-app' && only('intent', 'id', 'permissionId') && machineId(form.get('permissionId'))) {
    path = `/v1/machine-identities/${id}/app-requests/${form.get('permissionId')}/end`; body = { confirm: true }; done = 'app_ended';
  } else if (intent === 'stop' && only('intent', 'id')) {
    path = `/v1/machine-identities/${id}/stop`; body = { confirm: true }; done = 'stopped';
  } else return error('Invalid agent action', 400);
  let notice = 'unavailable', target = page;
  try {
    const response = await dependencies.api(path, { method: 'POST', body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    if (response.status === 403) return error('Current account access required', 403);
    const value: unknown = await response.json().catch(() => null);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.ok && record(value) && value.contract === machineIdentitiesContract) {
      const identity = parseMachineIdentity(value.identity);
      if (identity && (intent === 'create' || identity.id === id) && (intent !== 'stop' || identity.state === 'stopped')) {
        notice = value.changed === false ? 'unchanged' : done;
        target = `${list}/${identity.id}`;
      }
    } else if (!response.ok && Object.hasOwn(machineNotices, code)) {
      notice = code;
      if (code === 'machine_identity_not_found') target = list;
    }
  } catch { /* A lost response does not establish whether it was saved. */ }
  return back(notice, target);
}

const adminPage = '/admin/agents';
/** POST /admin/agents/action: approve or reject a request, or stop any identity. */
export async function handleAdminMachineIdentityAction(request: Request, expectedOrigin: string,
  dependencies: { getAccess: () => Promise<Access>; api: Api }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let access: Access;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect(adminPage, expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect(adminPage);
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  const form = await formBody(request), decision = form?.get('decision') ?? '', id = form?.get('id'), stop = decision === 'stop';
  if (!form || !machineId(id) || !['approved', 'rejected', 'stop'].includes(decision) || [...form.keys()].some(key => !['id', 'decision', 'reference', 'expectedVersion'].includes(key)) ||
      (!stop && !Number.isSafeInteger(Number(form.get('expectedVersion') || NaN)))) return error('Invalid decision', 400);
  if (!(stop ? access.access.capabilities.activateApplications : access.access.capabilities.reviewApplications)) return error('Operator permission required', 403);
  const reference = form.get('reference')?.trim();
  if (!machineReference(reference)) return redirect(`${adminPage}?notice=invalid_reference`, expectedOrigin);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/admin/machine-identities/${id}/${stop ? 'stop' : 'decision'}`, { method: 'POST',
      body: stop ? { reference } : { decision, reference, expectedVersion: Number(form.get('expectedVersion')) } });
    if (response.status === 401) return actionNotSavedRedirect(adminPage, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (operatorStepUpDenied(response.status, value)) return operatorStepUpRedirect(adminPage);
    const code = record(value) && typeof value.error === 'string' ? value.error : '';
    if (response.status === 403 && code !== 'independent_reviewer_required') return error('Operator permission required', 403);
    if (response.ok && record(value) && value.contract === adminMachineIdentitiesContract && typeof value.changed === 'boolean') {
      if (parseAdminMachineIdentity(value.identity)?.id === id) notice = !value.changed ? 'unchanged' : stop ? 'stopped' : decision;
    } else if (!response.ok && Object.hasOwn(adminMachineNotices, code)) notice = code;
  } catch { /* A lost response does not establish whether it was saved. */ }
  return redirect(`${adminPage}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}
