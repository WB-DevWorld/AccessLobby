import { sharingAppId, sharingPurpose } from './sharing-permissions';

/** CNS-004: the outside apps an organization uses, and whether they may ask its members for work details. */
export const organizationSharingContract = 'accesslobby.organization-sharing.v0.1';
export const installationsContract = 'accesslobby.organization-installations.v0.1';
export const workAppsPath = (organizationId: string) => `/organizations/${organizationId}/work-apps`;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const link = (value: unknown): value is string => { try { return text(value, 500) && new URL(value).protocol === 'https:'; } catch { return false; } };
export const revision = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
export const workspaceReference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._/-]{4,100}$/.test(value);

const choices = ['allowed', 'refused', 'withdrawn', 'not_asked', 'request_changed'] as const;
export type OrganizationChoice = typeof choices[number];
export type WorkRequest = { requestId: string; purposeCode: string; wording: string; wordingHash: string; choice: OrganizationChoice };
export type WorkApp = { installationId: string; revision: string; state: 'offered' | 'confirmed'; applicationId: string; app: string; company: string; privacyNoticeUrl: string | null;
  companyChecked: boolean; offerEndsAt: string | null; requests: WorkRequest[] };
export function parseWorkApps(value: unknown, organizationId: string): { organization: { id: string; name: string }; applications: WorkApp[] } | null {
  if (!record(value) || value.contract !== organizationSharingContract || !record(value.organization) || value.organization.id !== organizationId || !text(value.organization.name, 120) ||
      !Array.isArray(value.applications) || value.applications.length > 50) return null;
  const applications: WorkApp[] = [];
  for (const item of value.applications) {
    if (!record(item) || !sharingAppId(item.installationId) || !revision(item.revision) || (item.state !== 'offered' && item.state !== 'confirmed') || !sharingAppId(item.applicationId) ||
        !text(item.app, 120) || !text(item.company, 200) || !(item.privacyNoticeUrl === null || link(item.privacyNoticeUrl)) || typeof item.companyChecked !== 'boolean' ||
        !(item.offerEndsAt === null || (typeof item.offerEndsAt === 'string' && Number.isFinite(Date.parse(item.offerEndsAt)))) || !Array.isArray(item.requests)) return null;
    const requests: WorkRequest[] = [];
    for (const ask of item.requests) {
      if (!record(ask) || !sharingAppId(ask.requestId) || !sharingPurpose(ask.purposeCode) || !text(ask.wording, 6000) || typeof ask.wordingHash !== 'string' || !/^[0-9a-f]{64}$/.test(ask.wordingHash) ||
          !(choices as readonly unknown[]).includes(ask.choice)) return null;
      requests.push({ requestId: ask.requestId, purposeCode: ask.purposeCode, wording: ask.wording, wordingHash: ask.wordingHash, choice: ask.choice as OrganizationChoice });
    }
    applications.push({ installationId: item.installationId, revision: item.revision, state: item.state, applicationId: item.applicationId, app: item.app, company: item.company,
      privacyNoticeUrl: item.privacyNoticeUrl, companyChecked: item.companyChecked, offerEndsAt: item.offerEndsAt, requests });
  }
  return { organization: { id: organizationId, name: value.organization.name }, applications };
}

export function organizationChoiceStatus(choice: OrganizationChoice): { label: string; tone: 'success' | 'neutral' | 'warning'; detail: string } {
  switch (choice) {
    case 'allowed': return { label: 'Allowed', tone: 'success', detail: 'Each member still decides for themselves.' };
    case 'refused': return { label: 'Not allowed', tone: 'neutral', detail: 'The app receives no work details.' };
    case 'withdrawn': return { label: 'Stopped', tone: 'neutral', detail: 'The app receives no more work details.' };
    case 'request_changed': return { label: 'Paused: request changed', tone: 'warning', detail: 'Nothing is shared now. The company changed what it asks for. Read it again, then choose.' };
    case 'not_asked': return { label: 'Not decided', tone: 'neutral', detail: 'The app receives no work details until you allow it.' };
  }
}

export const workNotices: Record<string, { text: string; good: boolean }> = {
  accept: { text: 'Accepted. Now decide whether the app may ask members for work details.', good: true },
  decline: { text: 'Declined.', good: true },
  end: { text: 'Removed. The app receives no more work details.', good: true },
  allowed: { text: 'Allowed. Each member still decides for themselves.', good: true },
  refused: { text: 'Saved. The app receives no work details.', good: true },
  withdrawn: { text: 'Stopped. The app receives no more work details.', good: true },
  unchanged: { text: 'Nothing changed: this was already your choice.', good: true },
  invalid_workspace: { text: 'Not saved. Enter 4 to 100 letters, numbers or . _ / -', good: false },
  managers_required: { text: 'Not saved. Your organization has too few owners and administrators, and the time to name more has passed. Name them on its People page, then try again.', good: false },
  workspace_already_bound: { text: 'Not saved. Another organization already uses this workspace name in the app.', good: false },
  stale_installation: { text: 'Not saved. This changed while you were reading. Check it again.', good: false },
  installation_closed: { text: 'Not saved. This offer has ended.', good: false },
  installation_not_found: { text: 'Not saved. This app is no longer offered to your organization.', good: false },
  application_not_active: { text: 'Not saved. The app is not active now.', good: false },
  sharing_request_changed: { text: 'Not saved. The request changed while you were reading. Read it again, then choose.', good: false },
  organization_sharing_not_found: { text: 'Not saved. The app no longer asks for this.', good: false },
  unavailable: { text: 'We could not confirm the result. Check this page before trying again.', good: false },
};
