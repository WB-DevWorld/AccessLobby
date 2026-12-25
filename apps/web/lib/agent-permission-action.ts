import { actionFailurePage } from './action-failure';
import { applicationMachineAccessContract, appServiceNotices, parseApplicationMachineAccess, parsePersonAgent, personAgentNotices, personAgentsContract, personAgentsPage } from './agent-permissions';
import { actionNotSavedRedirect } from './auth-return';
import { machineId } from './machine-identities';
import { formBody } from './machine-identity-action';

type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** One checked form post: the call, then a notice that claims only what the answer proves. */
async function send(request: Request, origin: string, page: string, { hasSession, api }: Dependencies, notices: Record<string, unknown>,
  plan: (form: URLSearchParams) => { path: string; body: object; page?: string; done: (value: Record<string, unknown>) => string | null } | null): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await hasSession(); } catch { return error('Account access unavailable', 503); }
  const form = await formBody(request), step = form && plan(form), back = step?.page ?? page;
  if (!signedIn) return actionNotSavedRedirect(back, origin);
  if (!step) return error('Invalid action', 400);
  let notice = 'unavailable';
  try {
    const response = await api(step.path, { method: 'POST', body: step.body });
    if (response.status === 401) return actionNotSavedRedirect(back, origin);
    if (response.status === 403) return error('Current account access required', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.ok && record(value)) notice = step.done(value) ?? notice;
    else if (!response.ok && record(value) && typeof value.error === 'string' && Object.hasOwn(notices, value.error)) notice = value.error;
  } catch { /* A lost response does not establish whether it was saved. */ }
  return new Response(null, { status: 303, headers: { ...headers, location: new URL(`${back}?notice=${encodeURIComponent(notice)}`, origin).href } });
}
const only = (form: URLSearchParams, ...allowed: string[]) => [...form.keys()].every(key => allowed.includes(key));

/** POST /apps/manage/{id}/agents/action: the app's managers answer someone else's service or agent. */
export async function handleAppServiceAnswer(request: Request, origin: string, applicationId: string, dependencies: Dependencies): Promise<Response> {
  const id = applicationId.toLowerCase();
  if (!machineId(id)) return error('Invalid action', 400);
  return send(request, origin, `/apps/manage/${id}/agents`, dependencies, appServiceNotices, form => {
    const permission = form.get('permissionId'), answer = form.get('answer');
    if (!machineId(permission) || !only(form, 'permissionId', 'answer', 'access', 'days')) return null;
    if (answer !== 'approved' && answer !== 'refused' && answer !== 'ended') return null;
    const wanted = { approved: 'allowed', refused: 'refused', ended: 'ended' }[answer];
    return { path: `/v1/applications/${id}/machine-access/${permission}/answer`,
      body: answer === 'approved' ? { answer, access: form.get('access'), days: Number(form.get('days')) } : { answer },
      done: value => value.contract === applicationMachineAccessContract && parseApplicationMachineAccess(value, id)?.services.find(item => item.id === permission)?.state === wanted
        ? value.changed === false ? 'unchanged' : answer : null };
  });
}

/** POST /apps/agents/action: a person allows an AI agent to act for them in one app, answers one change it asked for, or stops it. */
export async function handlePersonAgentAction(request: Request, origin: string, dependencies: Dependencies): Promise<Response> {
  return send(request, origin, personAgentsPage, dependencies, personAgentNotices, form => {
    const intent = form.get('intent'), agent = form.get('agentId'), permission = form.get('permissionId');
    if (!machineId(agent)) return null;
    const page = `${personAgentsPage}/${agent}`;
    if (intent === 'allow' && only(form, 'intent', 'agentId', 'clientId', 'access', 'days')) return { page, path: `/v1/account/agents/${agent}/permissions`,
      body: { clientId: form.get('clientId'), access: form.get('access'), days: Number(form.get('days')) },
      done: value => { const id = value.permissionId; return parsePersonAgent(value, agent)?.permissions.some(item => item.id === id && !item.endedAt) ? 'allowed' : null; } };
    const change = form.get('changeId'), answer = form.get('answer');
    if (intent === 'answer' && machineId(change) && (answer === 'allowed' || answer === 'refused') && only(form, 'intent', 'agentId', 'changeId', 'answer')) return { page,
      path: `/v1/account/agent-changes/${change}/answer`, body: { answer },
      done: value => value.contract === personAgentsContract && value.changeId === change && value.answer === answer ? value.changed === false ? 'change_unchanged' : `change_${answer}` : null };
    if (intent === 'stop' && machineId(permission) && only(form, 'intent', 'agentId', 'permissionId')) return { page, path: `/v1/account/agent-permissions/${permission}/stop`, body: { confirm: true },
      done: value => value.contract === personAgentsContract && value.permissionId === permission && value.stopped === true ? value.changed === false ? 'unchanged' : 'stopped' : null };
    return null;
  });
}
