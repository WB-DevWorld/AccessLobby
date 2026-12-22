/** CNS-001: what a person shares with outside companies. Closed until the owner opens AccessLobby to them. */
export const sharingContract = 'accesslobby.sharing-permissions.v0.1';
export const sharingPath = '/apps/sharing';
export const sharingReturnPath = '/apps/sharing/return';
export const outsideAppsEnabled = (value = process.env.OUTSIDE_APPS_ENABLED) => value === 'true';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const when = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): value is T => typeof value === 'string' && (allowed as readonly string[]).includes(value);
export const sharingAppId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
/** The number of an unfinished sign-in at the outside sign-in service. Anything else is ignored. */
export const sharingContinue = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{10,64}$/.test(value);
/** Only the configured service, and only its permission step, is ever a way out of this site. */
export function outsideSignInUrl(value: unknown, configured = process.env.OUTSIDE_SIGN_IN_ORIGIN): string | null {
  if (!sharingContinue(value) || !configured) return null;
  try {
    const url = new URL(configured), local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
    return url.origin === configured && (url.protocol === 'https:' || local) ? `${configured}/interaction/${value}/permission` : null;
  } catch { return null; }
}
export const sharingPurpose = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_]{1,39}$/.test(value);

const link = (value: unknown): value is string => { try { return text(value, 500) && new URL(value).protocol === 'https:'; } catch { return false; } };

const states = ['allowed', 'not_asked', 'refused', 'withdrawn', 'request_changed', 'confirm_again', 'app_unavailable', 'organization_ended'] as const;
const needs = ['none', 'optional', 'needed'] as const;
export type SharingState = typeof states[number];
export type SharingScreen = { applicationId: string; purposeCode: string; company: string; app: string; requestId: string; language: string;
  privacyNoticeUrl: string; wording: string; wordingHash: string; name: typeof needs[number]; email: typeof needs[number]; work: typeof needs[number]; organizations: { id: string; name: string; role: string }[]; state: SharingState };
export function parseSharingScreen(value: unknown, applicationId: string, purposeCode: string): SharingScreen | null {
  if (!record(value) || value.contract !== sharingContract || value.applicationId !== applicationId || value.purposeCode !== purposeCode || !text(value.company, 200) ||
      !text(value.app, 120) || !sharingAppId(value.requestId) || !text(value.language, 5) || !link(value.privacyNoticeUrl) || !text(value.wording, 6000) || typeof value.wordingHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(value.wordingHash) || !oneOf(value.name, needs) || !oneOf(value.email, needs) || !oneOf(value.work, needs) || !oneOf(value.state, states) ||
      !Array.isArray(value.organizations) || value.organizations.length > 50) return null;
  const organizations: SharingScreen['organizations'] = [];
  for (const item of value.organizations) {
    if (!record(item) || !sharingAppId(item.id) || !text(item.name, 120) || !oneOf(item.role, ['owner', 'administrator', 'member'])) return null;
    organizations.push({ id: item.id, name: item.name, role: item.role });
  }
  return { applicationId, purposeCode, company: value.company, app: value.app, requestId: value.requestId, language: value.language, privacyNoticeUrl: value.privacyNoticeUrl, wording: value.wording,
    wordingHash: value.wordingHash, name: value.name, email: value.email, work: value.work, organizations, state: value.state };
}

export type SharingPermission = { applicationId: string; app: string; company: string; purposeCode: string; purpose: string; name: boolean; email: boolean; organization: string | null;
  state: SharingState; decidedAt: string; askAgainAt: string | null;
  privacyContact: string | null; deleteBy: string | null; deletedAt: string | null };
export function parseSharingPermissions(value: unknown): { truncated: boolean; permissions: SharingPermission[] } | null {
  if (!record(value) || value.contract !== sharingContract || typeof value.truncated !== 'boolean' || !Array.isArray(value.permissions) || value.permissions.length > 200) return null;
  const permissions: SharingPermission[] = [];
  for (const item of value.permissions) {
    if (!record(item) || !sharingAppId(item.applicationId) || !text(item.app, 120) || !text(item.company, 200) || !sharingPurpose(item.purposeCode) || !text(item.purpose, 300) ||
        typeof item.name !== 'boolean' || typeof item.email !== 'boolean' || !(item.organization === null || text(item.organization, 120)) || !oneOf(item.state, states) || !when(item.decidedAt) || !(item.askAgainAt === null || when(item.askAgainAt)) ||
        !(item.privacyContact === null || text(item.privacyContact, 254)) || !(item.deleteBy === null || when(item.deleteBy)) || !(item.deletedAt === null || when(item.deletedAt))) return null;
    permissions.push({ applicationId: item.applicationId, app: item.app, company: item.company, purposeCode: item.purposeCode, purpose: item.purpose, name: item.name,
      email: item.email, organization: item.organization, state: item.state, decidedAt: item.decidedAt, askAgainAt: item.askAgainAt,
      privacyContact: item.privacyContact, deleteBy: item.deleteBy, deletedAt: item.deletedAt });
  }
  return { truncated: value.truncated, permissions };
}

/** Whether anything is shared now, and what the person can do about it. */
export function sharingStatus(state: SharingState): { label: string; tone: 'success' | 'neutral' | 'warning'; detail: string; review: boolean; stop: boolean } {
  switch (state) {
    case 'allowed': return { label: 'Sharing', tone: 'success', detail: 'You allowed this. You can stop at any time.', review: true, stop: true };
    case 'confirm_again': return { label: 'Paused: confirm again', tone: 'warning', detail: 'Nothing is shared now. It is time to confirm this again, or stop it.', review: true, stop: true };
    case 'request_changed': return { label: 'Paused: request changed', tone: 'warning', detail: 'Nothing is shared now. The company changed what it asks for, or the app has a new owner.', review: true, stop: true };
    case 'app_unavailable': return { label: 'Paused: app unavailable', tone: 'warning', detail: 'Nothing is shared while this app is unavailable. You can still stop for good.', review: false, stop: true };
    case 'organization_ended': return { label: 'Paused: organization', tone: 'warning', detail: 'Nothing is shared now. Your organization no longer allows this app, or you are no longer a member.', review: true, stop: true };
    case 'refused': return { label: 'Not allowed', tone: 'neutral', detail: 'You chose not to share. You can change your mind.', review: true, stop: false };
    case 'withdrawn': return { label: 'Stopped', tone: 'neutral', detail: 'You stopped this. AccessLobby shares nothing more with this company for this purpose.', review: true, stop: false };
    case 'not_asked': return { label: 'Not decided', tone: 'neutral', detail: 'You have not answered this request.', review: true, stop: false };
  }
}
export const sharedItems = (item: { name: boolean; email: boolean; organization: string | null }) =>
  ['A private ID', ...(item.name ? ['your name'] : []), ...(item.email ? ['your email address'] : []), ...(item.organization ? [`your role in ${item.organization}`] : [])].join(', ');

export const sharingNotices: Record<string, { text: string; good: boolean }> = {
  allowed: { text: 'Saved. You allowed this request.', good: true },
  refused: { text: 'Saved. Nothing is shared for this request.', good: true },
  withdrawn: { text: 'Stopped. AccessLobby shares nothing more with this company for this purpose.', good: true },
  unchanged: { text: 'Nothing changed: this was already your choice.', good: true },
  sharing_request_changed: { text: 'Not saved. The request changed while you were reading. Read it again, then choose.', good: false },
  needed_item_missing: { text: 'Not saved. The app needs an item you did not allow.', good: false },
  organization_not_allowed: { text: 'Not saved. That organization does not allow this app now. Choose again.', good: false },
  sharing_request_not_found: { text: 'Not saved. This app no longer asks for this.', good: false },
  sharing_permission_not_found: { text: 'There is nothing to stop for that app.', good: false },
  unavailable: { text: 'We could not confirm the result. Check the list before trying again.', good: false },
};
