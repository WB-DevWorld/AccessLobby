import { invitationId } from './invitation-links';
import type { OrganizationRole, WorkspaceLoad } from './organization-workspace';

/** INV-001: invitations an organization sent to email addresses. */
export type EmailInvitationState = 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked';
export type EmailInvitation = { id: string; email: string | null; role: 'administrator' | 'member'; status: EmailInvitationState;
  createdAt: string; expiresAt: string; decidedAt: string | null; delivery: 'queued' | 'sent' | 'failed' | 'not_sent';
  memberPersonId: string | null; canRevoke: boolean };
export type EmailInvitations = { viewerRole: OrganizationRole; emailDelivery: 'on' | 'off'; invitations: EmailInvitation[]; nextCursor: string | null };
export type EmailInvitationFilters = { after?: string; status?: EmailInvitationState };

export const emailInvitationStates: Record<EmailInvitationState, string> = {
  pending: 'Waiting for an answer', expired: 'Expired', accepted: 'Accepted', declined: 'Declined', revoked: 'Withdrawn' };
const states = Object.keys(emailInvitationStates);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export function emailInvitationFilters(value: Record<string, unknown>): EmailInvitationFilters | null {
  const query: EmailInvitationFilters = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'after' && invitationId(item)) query.after = item.toLowerCase();
    else if (key === 'status' && item === '') continue;
    else if (key === 'status' && typeof item === 'string' && states.includes(item)) query.status = item as EmailInvitationState;
    else return null;
  }
  return query;
}

export function emailInvitationsHref(organizationId: string, query: EmailInvitationFilters = {}): string {
  return `/organizations/${organizationId}?${new URLSearchParams({ section: 'email-invitations', ...query })}`;
}

export function parseEmailInvitations(value: unknown, organizationId: string): EmailInvitations | null {
  if (!record(value) || value.contract !== 'accesslobby.organization-email-invitations.v0.1' || value.organizationId !== organizationId ||
      (value.viewerRole !== 'owner' && value.viewerRole !== 'administrator') || (value.emailDelivery !== 'on' && value.emailDelivery !== 'off') ||
      !Array.isArray(value.invitations) || value.invitations.length > 25 || !(value.nextCursor === null || invitationId(value.nextCursor))) return null;
  const invitations: EmailInvitation[] = [];
  for (const item of value.invitations) {
    if (!record(item) || !invitationId(item.id) || !(item.email === null || typeof item.email === 'string' && item.email.length <= 254) ||
        (item.role !== 'administrator' && item.role !== 'member') || typeof item.status !== 'string' || !states.includes(item.status) ||
        !date(item.createdAt) || !date(item.expiresAt) || !(item.decidedAt === null || date(item.decidedAt)) ||
        typeof item.delivery !== 'string' || !['queued', 'sent', 'failed', 'not_sent'].includes(item.delivery) ||
        !(item.memberPersonId === null || invitationId(item.memberPersonId)) || typeof item.canRevoke !== 'boolean') return null;
    invitations.push({ id: item.id, email: item.email, role: item.role, status: item.status as EmailInvitationState, createdAt: item.createdAt,
      expiresAt: item.expiresAt, decidedAt: item.decidedAt, delivery: item.delivery as EmailInvitation['delivery'],
      memberPersonId: item.memberPersonId, canRevoke: item.canRevoke });
  }
  return { viewerRole: value.viewerRole, emailDelivery: value.emailDelivery, invitations, nextCursor: value.nextCursor };
}

export async function loadEmailInvitations(organizationId: string, query: EmailInvitationFilters,
  api: (path: string) => Promise<Response>): Promise<WorkspaceLoad<EmailInvitations>> {
  try {
    const search = new URLSearchParams(query);
    const response = await api(`/v1/organizations/${organizationId}/email-invitations${search.size ? `?${search}` : ''}`);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 403) return { state: 'forbidden' };
    if (response.status !== 200) return { state: 'unavailable' };
    const data = parseEmailInvitations(await response.json(), organizationId);
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
}

/** What happened to the email itself. Only shown while the invitation can still be answered. */
export const emailDeliveryText: Record<EmailInvitation['delivery'], string> = {
  queued: 'The email is waiting to be sent.',
  sent: 'We sent the email. If it does not arrive, share the link.',
  failed: 'The email could not be sent. Check the address, or share the link.',
  not_sent: 'No email was sent. Share the link with them.',
};
