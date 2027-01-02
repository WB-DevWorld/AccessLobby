import { connectionClientId } from './account-connections';
import { safeApplicationLaunchUrl } from './application-launch';
import { isOrganizationType, type OrganizationType } from './organization-workspace';

/** ORG-001: the one organization, or none, that a connected app may see. */
export const organizationChoiceContract = 'accesslobby.organization-choice.v0.1';
/** ORG-005: an app may suggest the type of a new organization. Any other value is dropped. */
export const suggestedOrganizationType = (value: unknown): OrganizationType | null => isOrganizationType(value) ? value : null;
export const organizationChoicePage = (clientId: string, type?: unknown) =>
  `/apps/connected/${clientId}/organization${suggestedOrganizationType(type) ? `?type=${type}` : ''}`;
export const organizationChoiceApi = (clientId: string) => `/v1/account/connections/${encodeURIComponent(clientId)}/organization`;

export type OrganizationChoiceState = 'not_chosen' | 'chosen' | 'none' | 'ended';
export type ChoosableOrganization = { id: string; name: string; role: 'owner' | 'administrator' | 'member' };
export type OrganizationChoice = { clientId: string; applicationName: string | null; state: OrganizationChoiceState; organizationId: string | null;
  version: number; organizations: ChoosableOrganization[]; truncated: boolean; launchUrl: string | null };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const choiceOrganizationId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const name = (value: unknown): value is string => typeof value === 'string' && value.length >= 2 && value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value);
const states: readonly unknown[] = ['not_chosen', 'chosen', 'none', 'ended'], roles: readonly unknown[] = ['owner', 'administrator', 'member'];

export function parseOrganizationChoice(value: unknown, clientId: string): OrganizationChoice | null {
  if (!record(value) || value.contract !== organizationChoiceContract || value.clientId !== clientId || !connectionClientId(clientId) ||
      !(value.applicationName === null || name(value.applicationName)) || !record(value.choice) || !Array.isArray(value.organizations) ||
      value.organizations.length > 200 || typeof value.truncated !== 'boolean') return null;
  const { state, organizationId, version } = value.choice;
  if (!states.includes(state) || !Number.isSafeInteger(version) || (version as number) < 0 || (state === 'not_chosen') !== (version === 0) ||
      (state === 'chosen' ? !choiceOrganizationId(organizationId) : organizationId !== null)) return null;
  const organizations: ChoosableOrganization[] = [];
  for (const item of value.organizations) {
    if (!record(item) || !choiceOrganizationId(item.id) || !name(item.name) || !roles.includes(item.role)) return null;
    organizations.push({ id: item.id, name: item.name, role: item.role as ChoosableOrganization['role'] });
  }
  if (new Set(organizations.map(item => item.id)).size !== organizations.length) return null;
  return { clientId, applicationName: value.applicationName, state: state as OrganizationChoiceState, organizationId: organizationId as string | null,
    version: version as number, organizations, truncated: value.truncated, launchUrl: safeApplicationLaunchUrl(value.launchUrl) };
}

/** ORG-005: the organization just made for this app. It is named only when the current list has it, and it is not shared yet. */
export const newOrganization = (choice: OrganizationChoice, created: unknown): ChoosableOrganization | null =>
  choice.organizations.find(item => item.id === created && item.id !== choice.organizationId) ?? null;

/** What the app can see now, in one true sentence. */
export function organizationChoiceStatus(choice: OrganizationChoice, app: string): string {
  if (choice.state === 'none') return `${app} sees none of your organizations.`;
  if (choice.state === 'ended') return `${app} sees none of your organizations, because you left the one you chose or it closed. Choose again to share one.`;
  if (choice.state === 'not_chosen') return `You have not chosen yet. Until you do, ${app} can ask for the list of all your organizations.`;
  const chosen = choice.organizations.find(item => item.id === choice.organizationId);
  return chosen ? `${app} sees only ${chosen.name}.` : `${app} sees only the organization you chose, which is suspended.`;
}

export const organizationChoiceNotices: Record<string, { good: boolean; text: string }> = {
  saved: { good: true, text: 'Saved.' },
  unchanged: { good: true, text: 'Nothing changed. That was already your choice.' },
  organization_choice_changed: { good: false, text: 'Your choice changed after this page loaded. Check it below, then save again.' },
  organization_not_found: { good: false, text: 'You are no longer an active member of that organization. Choose another.' },
  unavailable: { good: false, text: 'We could not confirm the result. Check your choice below before trying again.' },
};
export const organizationChoiceErrorStatuses: Record<string, number> = { organization_choice_changed: 409, organization_not_found: 404 };
