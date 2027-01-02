import { adminUuid } from './admin-model';
import { capabilities, capabilityLabels, type Capability } from './company-access';

/** NOTE-001: what needs this person's attention in one organization. Read
 * against its contract; anything unexpected is "could not be checked", never
 * "nothing to do". */
export const organizationNoticesContract = 'accesslobby.organization-notices.v0.1';

type Stay = { personId: string; kind: 'guest' | 'supplier'; supplierName?: string; endsAt: string };
export type OrganizationNotices = {
  manager: boolean;
  lentToMe: { id: string; installationId: string; applicationName: string; capability: Capability; lenderPersonId: string; startsAt: string; endsAt: string }[];
  myParticipation: { kind: 'guest' | 'supplier'; supplierName?: string; endsAt: string } | null;
  waitingRequests: { installationId: string; applicationName: string; waiting: number; oldestAt: string }[];
  sponsoredEndingSoon: Stay[];
  withoutSponsor: Stay[];
  /** OWN-004: what the organization still needs to be well managed. For owners and administrators only. */
  managers: { missing: number; dueAt: string | null; appsPaused: boolean; oneOwner: boolean } | null;
  /** OWN-006: fewer than two owners can act, and when the organization is frozen for it. Owners and administrators only. */
  secondOwner: { owners: 0 | 1; dueAt: string } | null;
  leavingSoon: { personId: string; leavesFrom: string }[];
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 120): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const isCapability = (value: unknown): value is Capability => typeof value === 'string' && (capabilities as readonly string[]).includes(value);
const list = (value: unknown): value is unknown[] => Array.isArray(value) && value.length <= 50;
const kind = (value: unknown): value is 'guest' | 'supplier' => value === 'guest' || value === 'supplier';

function stay(item: unknown): Stay | null {
  if (!record(item) || !adminUuid(item.personId) || !kind(item.kind) || !instant(item.endsAt) ||
      (item.kind === 'supplier') !== text(item.supplierName, 100)) return null;
  return { personId: item.personId.toLowerCase(), kind: item.kind, ...(item.kind === 'supplier' ? { supplierName: item.supplierName as string } : {}),
    endsAt: item.endsAt };
}

export function parseOrganizationNotices(value: unknown, organizationId: string): OrganizationNotices | null {
  if (!record(value) || value.contract !== organizationNoticesContract || value.organizationId !== organizationId.toLowerCase() ||
      typeof value.manager !== 'boolean' || !list(value.lentToMe) || !list(value.waitingRequests) || !list(value.sponsoredEndingSoon) ||
      !list(value.withoutSponsor) || !list(value.leavingSoon)) return null;
  const lentToMe: OrganizationNotices['lentToMe'] = [];
  for (const item of value.lentToMe) {
    if (!record(item) || !adminUuid(item.id) || !adminUuid(item.installationId) || !text(item.applicationName) || !isCapability(item.capability) ||
        !adminUuid(item.lenderPersonId) || !instant(item.startsAt) || !instant(item.endsAt)) return null;
    lentToMe.push({ id: item.id.toLowerCase(), installationId: item.installationId.toLowerCase(), applicationName: item.applicationName,
      capability: item.capability, lenderPersonId: item.lenderPersonId.toLowerCase(), startsAt: item.startsAt, endsAt: item.endsAt });
  }
  let myParticipation: OrganizationNotices['myParticipation'] = null;
  if (value.myParticipation !== null) {
    const mine = value.myParticipation;
    if (!record(mine) || !kind(mine.kind) || !instant(mine.endsAt) || (mine.kind === 'supplier') !== text(mine.supplierName, 100)) return null;
    myParticipation = { kind: mine.kind, ...(mine.kind === 'supplier' ? { supplierName: mine.supplierName as string } : {}), endsAt: mine.endsAt };
  }
  const waitingRequests: OrganizationNotices['waitingRequests'] = [];
  for (const item of value.waitingRequests) {
    if (!record(item) || !adminUuid(item.installationId) || !text(item.applicationName) || !Number.isSafeInteger(item.waiting) ||
        (item.waiting as number) < 1 || !instant(item.oldestAt)) return null;
    waitingRequests.push({ installationId: item.installationId.toLowerCase(), applicationName: item.applicationName, waiting: item.waiting as number,
      oldestAt: item.oldestAt });
  }
  const sponsoredEndingSoon = value.sponsoredEndingSoon.map(stay), withoutSponsor = value.withoutSponsor.map(stay);
  if (sponsoredEndingSoon.some(item => !item) || withoutSponsor.some(item => !item)) return null;
  let managers: OrganizationNotices['managers'] = null;
  if (value.managers !== null) {
    const now = value.managers;
    if (!record(now) || !Number.isSafeInteger(now.missing) || (now.missing as number) < 0 || !(now.dueAt === null || instant(now.dueAt)) ||
        typeof now.appsPaused !== 'boolean' || typeof now.oneOwner !== 'boolean') return null;
    managers = { missing: now.missing as number, dueAt: now.dueAt, appsPaused: now.appsPaused, oneOwner: now.oneOwner };
  }
  let secondOwner: OrganizationNotices['secondOwner'] = null;
  if (value.secondOwner !== null) {
    const now = value.secondOwner;
    if (!record(now) || (now.owners !== 0 && now.owners !== 1) || !instant(now.dueAt)) return null;
    secondOwner = { owners: now.owners, dueAt: now.dueAt };
  }
  const leavingSoon: OrganizationNotices['leavingSoon'] = [];
  for (const item of value.leavingSoon) {
    if (!record(item) || !adminUuid(item.personId) || !instant(item.leavesFrom)) return null;
    leavingSoon.push({ personId: item.personId.toLowerCase(), leavesFrom: item.leavesFrom });
  }
  if (!value.manager && (managers || secondOwner || leavingSoon.length || waitingRequests.length || sponsoredEndingSoon.length || withoutSponsor.length)) return null;
  return { manager: value.manager, lentToMe, myParticipation, waitingRequests, sponsoredEndingSoon: sponsoredEndingSoon as Stay[],
    withoutSponsor: withoutSponsor as Stay[], managers, secondOwner, leavingSoon };
}

export type NoticesLoad = { state: 'ready'; data: OrganizationNotices } | { state: 'signed-out' | 'unavailable' };
export async function loadOrganizationNotices(organizationId: string, fetcher: (path: string) => Promise<Response>): Promise<NoticesLoad> {
  try {
    const response = await fetcher(`/v1/organizations/${organizationId.toLowerCase()}/notices`);
    if (response.status === 401) return { state: 'signed-out' };
    const data = response.status === 200 ? parseOrganizationNotices(await response.json(), organizationId) : null;
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch (error) {
    return error instanceof Error && error.message === 'signed_out' ? { state: 'signed-out' } : { state: 'unavailable' };
  }
}

export const noticeCount = (notices: OrganizationNotices) => notices.lentToMe.length + notices.waitingRequests.length +
  notices.sponsoredEndingSoon.length + notices.withoutSponsor.length + notices.leavingSoon.length + (notices.managers?.missing ? 1 : 0) + (notices.secondOwner ? 1 : 0) + (notices.myParticipation ? 1 : 0);
export const lentLabel = (capability: Capability) => capabilityLabels[capability];
