import { workspacePath, workspaceUuid } from './organization-workspace';

/** LEAVE-001: who left, and what is known about each app afterwards. */
export type DepartureState = 'closed' | 'waiting' | 'cannot_confirm';
export type DepartureApp = { applicationId: string; name: string; state: DepartureState; proof: string; at: string | null };
export type Departure = { id: string; personId: string; reason: 'left' | 'removed'; endedAt: string; memberAgain: boolean; apps: DepartureApp[] };

export const departureStateLabels: Record<DepartureState, string> = { closed: 'Closed', waiting: 'Waiting', cannot_confirm: 'Cannot confirm' };
export const departureProofText: Record<string, string> = {
  app_told: 'The app received our notice that this person left.',
  sessions_refused: 'New entry is refused, and the app has been told that the open session is over.',
  sessions_ending: 'New entry is refused. The app checks open sessions with us and closes them within two minutes.',
  telling_app: 'We are telling the app now.',
  app_not_reached: 'Our notice did not reach the app. Check this person’s access inside the app.',
  entry_refused: 'New entry is refused. This app does not tell us about a session that was already open, so check inside the app.',
  app_decides: 'What your organization allowed in this app has ended. The app itself decides whether this person can still open it, so check inside the app.',
  given_again: 'Someone has given this person entry to the app again since they left.',
};
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const date = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

export type DepartureQuery = { person?: string; notice?: 'removed' };
export const departuresPath = (id: string, query: DepartureQuery = {}) => `${workspacePath(id)}/leavers${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;
/** `?person=<id>` shows one person; anything else is refused. */
export function departureQuery(value: Record<string, string | string[] | undefined>): DepartureQuery | null {
  const { person, notice, ...rest } = value;
  if (Object.keys(rest).length || person !== undefined && !workspaceUuid(person) || notice !== undefined && notice !== 'removed') return null;
  return { ...(person ? { person: person.toLowerCase() } : {}), ...(notice ? { notice } : {}) };
}

export function parseDepartures(value: unknown, organizationId: string): Departure[] | null {
  if (!record(value) || value.contract !== 'accesslobby.organization-departures.v0.1' || value.organizationId !== organizationId || !Array.isArray(value.departures)) return null;
  const result: Departure[] = [];
  for (const item of value.departures) {
    if (!record(item) || !workspaceUuid(item.id) || !workspaceUuid(item.personId) || !(item.reason === 'left' || item.reason === 'removed') ||
        !date(item.endedAt) || typeof item.memberAgain !== 'boolean' || !Array.isArray(item.apps)) return null;
    const apps: DepartureApp[] = [];
    for (const app of item.apps) {
      if (!record(app) || !workspaceUuid(app.applicationId) || typeof app.name !== 'string' || !app.name || typeof app.state !== 'string' ||
          !Object.hasOwn(departureStateLabels, app.state) || typeof app.proof !== 'string' || !Object.hasOwn(departureProofText, app.proof) ||
          !(app.at === null || date(app.at))) return null;
      apps.push({ applicationId: app.applicationId, name: app.name, state: app.state as DepartureState, proof: app.proof, at: app.at });
    }
    result.push({ id: item.id, personId: item.personId, reason: item.reason, endedAt: item.endedAt, memberAgain: item.memberAgain, apps });
  }
  return result;
}

export async function loadDepartures(organizationId: string, person: string | undefined, api: (path: string) => Promise<Response>):
  Promise<{ state: 'ready'; departures: Departure[] } | { state: 'signed-out' | 'not-allowed' | 'unavailable' }> {
  try {
    const response = await api(`/v1/organizations/${organizationId}/departures${person ? `?person=${person}` : ''}`);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 403 || response.status === 404) return { state: 'not-allowed' };
    const departures = response.status === 200 ? parseDepartures(await response.json(), organizationId) : null;
    return departures ? { state: 'ready', departures } : { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
}
