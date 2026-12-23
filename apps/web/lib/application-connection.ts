import { errorHelp } from './developer-docs';
import { lifecycleUuid } from './application-lifecycle';

/** DEV-002: what AccessLobby has recorded about one app's connection. */
export const applicationConnectionContract = 'accesslobby.application-connection.v0.1';
const checkIds = ['active', 'domain', 'identity', 'entry', 'receipt', 'session_check', 'sign_out', 'sign_out_notice'] as const;
const checkStates = ['working', 'attention', 'not_seen', 'registered', 'not_registered'] as const;
export type ConnectionCheckId = typeof checkIds[number];
export type ConnectionCheckState = typeof checkStates[number];
export type ConnectionCheck = { id: ConnectionCheckId; state: ConnectionCheckState; lastAcceptedAt: string | null; lastRefusal: { at: string; code: string } | null };
export type ApplicationConnection = { application: { id: string; clientId: string; name: string }; checkedAt: string; recordedSince: string;
  checks: Record<ConnectionCheckId, ConnectionCheck> };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

export function parseApplicationConnection(value: unknown, applicationId: string): ApplicationConnection | null {
  if (!record(value) || value.contract !== applicationConnectionContract || !record(value.application) || !Array.isArray(value.checks) ||
      !lifecycleUuid(value.application.id) || value.application.id.toLowerCase() !== applicationId.toLowerCase() ||
      typeof value.application.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(value.application.clientId) ||
      typeof value.application.name !== 'string' || value.application.name.length < 2 || value.application.name.length > 120 ||
      !instant(value.checkedAt) || !instant(value.recordedSince) || value.checks.length !== checkIds.length) return null;
  const checks = {} as ApplicationConnection['checks'];
  for (const [index, id] of checkIds.entries()) {
    const item: unknown = value.checks[index];
    if (!record(item) || item.id !== id || !checkStates.includes(item.state as ConnectionCheckState) ||
        !(item.lastAcceptedAt === null || instant(item.lastAcceptedAt))) return null;
    const refusal = item.lastRefusal;
    if (refusal !== null && (!record(refusal) || !instant(refusal.at) || typeof refusal.code !== 'string' || !/^[a-z_]{3,64}$/.test(refusal.code))) return null;
    checks[id] = { id, state: item.state as ConnectionCheckState, lastAcceptedAt: item.lastAcceptedAt,
      lastRefusal: refusal === null ? null : { at: refusal.at as string, code: refusal.code as string } };
  }
  const { id, clientId, name } = value.application;
  return { application: { id, clientId, name }, checkedAt: value.checkedAt, recordedSince: value.recordedSince, checks };
}

export const connectionStateLabels: Record<ConnectionCheckState, { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  working: { label: 'Working', tone: 'success' }, attention: { label: 'Needs attention', tone: 'warning' },
  not_seen: { label: 'Not seen yet', tone: 'neutral' }, registered: { label: 'Address registered', tone: 'neutral' },
  not_registered: { label: 'No address', tone: 'neutral' },
};

/** Each row says what the state means and, where it helps, what to do. */
export const connectionCopy: Record<ConnectionCheckId, { title: string; text: Partial<Record<ConnectionCheckState, string>>; help?: string }> = {
  active: { title: 'App is active', text: { working: 'People can sign in to it.', attention: 'Nobody can sign in to it until AccessLobby activates it.' } },
  domain: { title: 'Domain is proved', text: { working: 'The proof matches your callback address.', not_seen: 'There is no proof for the current callback address.' } },
  identity: { title: 'Sign-in', text: { working: 'Your app asked who the person is.', not_seen: 'Sign in to your app once, then check again.' }, help: '/developers/connect#person' },
  entry: { title: 'Entry check', text: { working: 'Your app asks whether each person may enter.',
    attention: 'People signed in, but your app did not ask whether they may enter. Your entry policy may not be applied.',
    not_seen: 'Your app asks this right after sign-in.' }, help: '/developers/connect#entry' },
  receipt: { title: 'Session receipt', text: { working: 'Your app gets a receipt for each session.',
    attention: 'Your app did not get a receipt for its latest sign-ins, so it cannot find out when a session should end.',
    not_seen: 'Your app asks for one at sign-in.' }, help: '/developers/connect#person' },
  session_check: { title: 'Session check', text: { working: 'Your app asks whether sessions still stand.',
    attention: 'Your app gets receipts but has stopped checking them. People may stay signed in after they sign out or lose access.',
    not_seen: 'Due 30 seconds after sign-in, when the person next does something.' }, help: '/developers/connect#session' },
  sign_out: { title: 'Sign out everywhere', text: { working: 'Your app can end the whole AccessLobby sign-in.',
    not_seen: 'Nobody has used this choice in your app yet.' }, help: '/developers/connect#sign-out' },
  sign_out_notice: { title: 'Sign-out notice', text: { registered: 'We send a notice here when a sign-in ends. We do not know if your app acts on it.',
    not_registered: 'Optional when your app checks its sessions.' }, help: '/developers/connect#sign-out' },
};

/** The advice for a refusal, only for codes the public guide explains. */
export const refusalAdvice = (code: string): string | null => Object.hasOwn(errorHelp, code) ? errorHelp[code]!.meaning : null;

/** What AccessLobby can and cannot do in this app, from what the app is seen to do. */
export function connectionControls({ checks }: ApplicationConnection): { label: string; answer: string; detail: string }[] {
  const asksEntry = checks.entry.state === 'working', checksSessions = checks.session_check.state === 'working';
  const notice = checks.sign_out_notice.state === 'registered';
  return [
    { label: 'Stop new sign-ins', answer: 'Yes', detail: 'Suspending the app or a person stops the next sign-in.' },
    { label: 'Decide who may enter', answer: asksEntry ? 'Yes' : 'Not confirmed', detail: asksEntry ? 'Your app asks AccessLobby each time.' : 'This works only when your app asks.' },
    { label: 'End a session that is open now', answer: checksSessions ? 'Yes, within 30 seconds of use' : 'Not confirmed',
      detail: checksSessions ? 'Your app checks its sessions. If AccessLobby cannot be reached, a session can last up to 90 seconds more.' : notice ? 'Your app gets a sign-out notice, but we cannot see if it acts on it.' : 'Your app has not been seen checking its sessions.' },
    { label: 'Change roles or permissions inside the app', answer: 'No', detail: 'Only your app does this.' },
    { label: 'Read or delete data inside the app', answer: 'No', detail: 'Only your app does this, including when someone deletes their AccessLobby account.' },
  ];
}
