import { actionFailurePage } from './action-failure';
import { parseOrganizationFacts, type OrganizationFacts } from './organization-facts';
import type { CurrentIdentityResult } from './current-identity-model';

export const invitationLinkContract = 'accesslobby.invitation-link.v0.1' as const;
export const invitationId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export type InvitationStatus = 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked' | 'unavailable';
/** Why an invitation is unavailable. Older APIs omit it; the organization wording is then kept. */
export type InvitationUnavailableReason = 'organization' | 'inviter_authority';
export type InvitationLink = { invitation: { id: string; organizationId: string; organizationName: string;
  role: 'member' | 'administrator'; status: InvitationStatus; expiresAt: string; decidedAt: string | null;
  unavailableReason?: InvitationUnavailableReason;
  /** SCIM-001: sent because the organization's own staff directory lists this person. */
  staffImport?: true;
  /** INV-002. Null or false when an earlier API leaves them out. */
  organization: OrganizationFacts | null; inviter: { name: string | null; role: 'owner' | 'administrator' | 'member' | null } | null;
  sameNameAsYours: boolean; reported: boolean }; canRespond: boolean };
export const invitationReportReasons = {
  unknown_sender: 'I don’t know this person or organization', impersonation: 'It pretends to be someone else',
  unwanted: 'I keep getting invitations I don’t want', harmful: 'It is offensive, threatening or a scam',
} as const;
export type InvitationReportReason = keyof typeof invitationReportReasons;

export function invitationPath(id: unknown): string | null { return invitationId(id) ? `/invitations/${id.toLowerCase()}` : null; }
export function invitationLoginPath(id: unknown): string | null {
  const path = invitationPath(id);
  return path ? `/auth/login?${new URLSearchParams({ returnTo: path })}` : null;
}
export function invitationUrl(origin: string, id: unknown): string | null {
  const path = invitationPath(id);
  try {
    const url = new URL(origin);
    return path && ['http:', 'https:'].includes(url.protocol) && url.origin === origin ? new URL(path, origin).href : null;
  } catch { return null; }
}

export function parseInvitationLink(value: unknown, expectedId: string): InvitationLink | null {
  if (!record(value) || value.contract !== invitationLinkContract || !record(value.invitation) || typeof value.canRespond !== 'boolean') return null;
  const item = value.invitation;
  if (!invitationId(expectedId) || item.id !== expectedId.toLowerCase() || !invitationId(item.organizationId) ||
      typeof item.organizationName !== 'string' || item.organizationName.length < 2 || item.organizationName.length > 120 ||
      /[\x00-\x1f\x7f]/.test(item.organizationName) || (item.role !== 'member' && item.role !== 'administrator') ||
      typeof item.status !== 'string' || !['pending', 'expired', 'accepted', 'declined', 'revoked', 'unavailable'].includes(item.status) ||
      !date(item.expiresAt) || !(item.decidedAt === null || date(item.decidedAt)) || (value.canRespond && item.status !== 'pending')) return null;
  const reason = item.unavailableReason;
  if (reason !== undefined && (item.status !== 'unavailable' || (reason !== 'organization' && reason !== 'inviter_authority'))) return null;
  const inviter = record(item.inviter) && (item.inviter.name === null || typeof item.inviter.name === 'string' && item.inviter.name.length <= 160) &&
    (item.inviter.role === null || ['owner', 'administrator', 'member'].includes(item.inviter.role as string))
    ? item.inviter as NonNullable<InvitationLink['invitation']['inviter']> : null;
  return { invitation: { id: item.id, organizationId: item.organizationId, organizationName: item.organizationName,
    role: item.role, status: item.status as InvitationStatus, expiresAt: item.expiresAt, decidedAt: item.decidedAt,
    ...(reason ? { unavailableReason: reason as InvitationUnavailableReason } : {}),
    organization: parseOrganizationFacts(item.organization), inviter: inviter && { name: inviter.name, role: inviter.role },
    sameNameAsYours: item.sameNameAsYours === true, reported: item.reported === true,
    ...(item.staffImport === true ? { staffImport: true as const } : {}) }, canRespond: value.canRespond };
}

export const invitationStateText: Record<InvitationStatus, string> = {
  pending: 'You have been invited to join.', expired: 'This invitation expired. Ask for a new invitation.',
  accepted: 'You accepted this invitation.', declined: 'You declined this invitation.', revoked: 'This invitation was revoked.',
  unavailable: 'This organization is currently unavailable.',
};
export const invitationInviterAuthorityText = 'This invitation is no longer valid. Ask a current owner or administrator to invite you again.';
/** The visible state for one parsed invitation, including why it is unavailable. */
export function invitationStateMessage(invitation: InvitationLink['invitation']): string {
  return invitation.status === 'unavailable' && invitation.unavailableReason === 'inviter_authority'
    ? invitationInviterAuthorityText : invitationStateText[invitation.status];
}
export const invitationNotices: Record<string, string> = {
  accepted: 'Invitation accepted.', declined: 'Invitation declined.',
  invitation_not_found: 'This invitation can no longer be answered. Check its current status.',
  already_a_member: 'You already belong to this organization.',
  invalid_member_name: 'Nothing was sent yet. Enter your name in 2 to 80 characters, without a link, email address or phone number, or leave it empty.',
  reported: 'Thank you. AccessLobby’s operators will look at your report. The organization is not told that you reported it.',
  choose_reason: 'Choose a reason before sending the report. Nothing was sent.',
  unavailable: 'The result could not be confirmed. Check the invitation before trying again.',
};
const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };

async function form(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; length += part.value.byteLength;
      if (length > 4096) { await reader.cancel(); return null; } chunks.push(part.value); }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}

/** A native, deliberate same-origin POST; a link visit never accepts an invitation. */
export async function handleInvitationResponse(request: Request, expectedOrigin: string, id: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = invitationPath(id);
  if (!path || !invitationId(id)) return error('Invitation unavailable', 404);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(invitationLoginPath(id)!, expectedOrigin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const body = await form(request), keys = ['intent', 'decision', 'confirmResponse'];
  // NAM-001: optional, so a page opened before the field existed still works. Sent only when accepting.
  if (!body || keys.some(key => body.getAll(key).length !== 1) || body.getAll('name').length > 1 || [...body.keys()].some(key => !keys.includes(key) && key !== 'name') ||
      body.get('intent') !== 'respond-invitation' || body.get('confirmResponse') !== 'yes' ||
      (body.get('decision') !== 'accept' && body.get('decision') !== 'decline')) return error('Confirm the invitation response', 400);
  const decision = body.get('decision')!, name = decision === 'accept' ? body.get('name')?.trim() : '';
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/invitations/${id.toLowerCase()}/respond`, { method: 'POST', body: { decision, ...(name ? { name } : {}) } });
    if (response.status === 401) return redirect(invitationLoginPath(id)!, expectedOrigin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value: unknown = await response.json().catch(() => null);
    if ([200, 201].includes(response.status) && record(value) && invitationId(value.organizationId) && value.accepted === (decision === 'accept')) {
      notice = decision === 'accept' ? 'accepted' : 'declined';
    } else if (!response.ok && record(value) && typeof value.error === 'string' &&
        ['invitation_not_found', 'already_a_member', 'invalid_member_name'].includes(value.error)) notice = value.error;
  } catch { /* The current read is the authority after an uncertain response. */ }
  return redirect(`${path}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}

/** INV-002: a deliberate same-origin report. It also declines an invitation that was still waiting. */
export async function handleInvitationReport(request: Request, expectedOrigin: string, id: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = invitationPath(id);
  if (!path || !invitationId(id)) return error('Invitation unavailable', 404);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(invitationLoginPath(id)!, expectedOrigin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const body = await form(request), reason = body?.get('reason');
  if (!body || [...body.keys()].some(key => key !== 'reason') || body.getAll('reason').length > 1) return error('Invalid report', 400);
  if (!reason) return redirect(`${path}?notice=choose_reason`, expectedOrigin);
  if (!Object.hasOwn(invitationReportReasons, reason)) return error('Invalid report', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(`/v1/invitations/${id.toLowerCase()}/report`, { method: 'POST', body: { reason } });
    if (response.status === 401) return redirect(invitationLoginPath(id)!, expectedOrigin);
    if (response.status === 403) return error('Account unavailable', 403);
    const value: unknown = await response.json().catch(() => null);
    if (response.status === 200 && record(value) && value.contract === 'accesslobby.invitation-report.v0.1' &&
        value.invitationId === id.toLowerCase() && value.reported === true) notice = 'reported';
  } catch { /* The current read is the authority after an uncertain response. */ }
  return redirect(`${path}?notice=${notice}`, expectedOrigin);
}
