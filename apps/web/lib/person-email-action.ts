import { actionFailurePage } from './action-failure';
import { adminContract, adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect } from './operator-step-up-remedy';
import { readForm, type PersonActionDependencies } from './person-controls-action';

/** PPL-001. Shown on the People page; the address itself never comes back in a link. */
export const personEmailNotices: Record<string, string> = {
  no_match: 'No account was found for that email address. Check the spelling. Accounts that have not signed in since 25 December 2026, or have not confirmed their address, cannot be found this way: ask the person for their AccessLobby ID.',
  invalid_person_email: 'Enter one whole email address, such as ama@example.com.',
  person_email_lookup_limit: 'You have reached the limit of 30 searches in an hour. Try again later.',
  unavailable: 'The search could not be completed. Please try again.',
};
const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);

export async function handlePersonEmailLookup(request: Request, expectedOrigin: string, dependencies: PersonActionDependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const go = (path: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });
  let access: Awaited<ReturnType<PersonActionDependencies['getAccess']>>;
  try { access = await dependencies.getAccess(); } catch { return error('Administration is unavailable', 503); }
  if (access.state === 'signed-out') return actionNotSavedRedirect('/admin/people', expectedOrigin);
  if (needsOperatorVerification(access)) return operatorStepUpRedirect('/admin/people');
  if (access.state === 'forbidden') return error('Operator access required', 403);
  if (access.state !== 'ready') return error('Administration is unavailable', 503);
  if (access.access.capabilities.managePeople !== true) return error('Person administration access required', 403);
  const form = await readForm(request);
  if (!form || form.getAll('email').length !== 1 || [...form.keys()].length !== 1) return error('Invalid search', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api('/v1/admin/people/email-lookup', { method: 'POST', body: { email: form.get('email') } });
    if (response.status === 401) return actionNotSavedRedirect('/admin/people', expectedOrigin);
    const body = await response.json().catch(() => ({})) as { contract?: string; personId?: unknown; error?: string };
    if (operatorStepUpDenied(response.status, body)) return operatorStepUpRedirect('/admin/people');
    if (response.status === 403) return error('Person administration access required', 403);
    if (response.ok && body.contract === adminContract) {
      if (adminUuid(body.personId)) return go(`/admin/people/${body.personId}`);
      if (body.personId === null) notice = 'no_match';
    } else if (typeof body.error === 'string' && Object.hasOwn(personEmailNotices, body.error)) notice = body.error;
  } catch { /* A search changes nothing, so it is safe to repeat. */ }
  return go(`/admin/people?notice=${notice}`);
}
