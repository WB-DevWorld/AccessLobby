import { sharingAppId, sharingPurpose } from './sharing-permissions';

/** CNS-003: people who stopped sharing with a company, by private ID only, and what it must delete. */
export const sharingStopsContract = 'accesslobby.sharing-stops.v0.3';
export const stoppedPath = (organizationId: string) => `/organizations/${organizationId}/outside-apps/stopped`;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const when = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const subject = (value: unknown): value is string => typeof value === 'string' && /^alx_[A-Za-z0-9_-]{43}$/.test(value);
const version = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= 2_147_483_647;
/** 0 when the person stopped; otherwise the number of the organization's answer that ended (CNS-005). */
const answer = (value: unknown): value is number => value === 0 || version(value);

/** Names the end of a member's stay in their organization, or null (CNS-007). */
const stayed = (value: unknown): value is string | null => value === null || (typeof value === 'string' && /^[0-9a-f]{32}$/.test(value));

export type SharingStop = { applicationId: string; app: string; purposeCode: string; version: number; organizationAnswer: number; stay: string | null; subject: string; stoppedAt: string; deleteBy: string;
  overdue: boolean; everything: boolean; name: boolean; email: boolean; work: boolean };
export type SharingStops = { organization: { id: string; name: string }; deletionDays: number; truncated: boolean; stops: SharingStop[] };
export function parseSharingStops(value: unknown, organizationId: string): SharingStops | null {
  if (!record(value) || value.contract !== sharingStopsContract || !record(value.organization) || value.organization.id !== organizationId || typeof value.organization.name !== 'string' ||
      !version(value.deletionDays) || typeof value.truncated !== 'boolean' || !Array.isArray(value.stops) || value.stops.length > 100) return null;
  const stops: SharingStop[] = [];
  for (const item of value.stops) {
    if (!record(item) || !sharingAppId(item.applicationId) || typeof item.app !== 'string' || !item.app || !sharingPurpose(item.purposeCode) || !version(item.version) || !answer(item.organizationAnswer) || !stayed(item.stay) || !subject(item.subject) ||
        !when(item.stoppedAt) || !when(item.deleteBy) || [item.overdue, item.everything, item.name, item.email, item.work].some(flag => typeof flag !== 'boolean') ||
        !(item.everything || item.name || item.email || item.work)) return null;
    stops.push({ applicationId: item.applicationId, app: item.app, purposeCode: item.purposeCode, version: item.version, organizationAnswer: item.organizationAnswer, stay: item.stay, subject: item.subject, stoppedAt: item.stoppedAt, deleteBy: item.deleteBy,
      overdue: item.overdue as boolean, everything: item.everything as boolean, name: item.name as boolean, email: item.email as boolean, work: item.work as boolean });
  }
  return { organization: { id: organizationId, name: value.organization.name }, deletionDays: value.deletionDays, truncated: value.truncated, stops };
}
export const toDelete = (stop: SharingStop) => stop.everything ? 'Everything AccessLobby gave you for this purpose' :
  [stop.name && 'Name', stop.email && 'Email address', stop.work && 'Work details'].filter(Boolean).join(', ');

/** One checkbox value names one exact stop. */
export const stopValue = (stop: Pick<SharingStop, 'applicationId' | 'purposeCode' | 'version' | 'organizationAnswer' | 'stay' | 'subject'>) => [stop.applicationId, stop.purposeCode, stop.version, stop.organizationAnswer, stop.stay ?? '', stop.subject].join(':');
export function parseStopValue(value: string) {
  const [applicationId, purposeCode, number, ended, stay, id, ...rest] = value.split(':');
  if (rest.length || !sharingAppId(applicationId) || !sharingPurpose(purposeCode) || !/^[1-9]\d{0,9}$/.test(number ?? '') || !version(Number(number)) || !/^(0|[1-9]\d{0,9})$/.test(ended ?? '') || !answer(Number(ended)) || stay === undefined || !stayed(stay || null) || !subject(id)) return null;
  return { applicationId, purposeCode, version: Number(number), organizationAnswer: Number(ended), stay: stay || null, subject: id };
}

export const stopNotices: Record<string, { text: string; good: boolean }> = {
  confirmed: { text: 'Saved. The people concerned can see that you deleted their details.', good: true },
  unchanged: { text: 'Already recorded. Nothing changed.', good: true },
  none_chosen: { text: 'Not saved. Choose at least one line.', good: false },
  sharing_stops_changed: { text: 'Not saved. The list changed. Check it, then choose again.', good: false },
  unavailable: { text: 'We could not confirm the result. Check the list before trying again.', good: false },
};
