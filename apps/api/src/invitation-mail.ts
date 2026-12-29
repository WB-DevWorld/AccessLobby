import type { MailMessage } from './mail-sender.js';
import { hasContactDetails } from './inviter-name.js';
import { mailLayout } from './mail-layout.js';

/** Anyone can create an organization with any name, so a name must not turn
 * AccessLobby's email into someone else's advertisement or phishing message.
 * One that carries a link, an address or a phone number is left out. */
export function mailableOrganizationName(name: string): string | null {
  return name.length > 80 || hasContactDetails(name) ? null : name;
}

export function invitationMail(invitation: { id: string; email: string; organizationName: string; role: 'administrator' | 'member';
  expiresAt: Date }, webOrigin: string, attempt: number): MailMessage {
  const link = new URL(`/invitations/${invitation.id}`, webOrigin).href;
  const name = mailableOrganizationName(invitation.organizationName), role = invitation.role === 'administrator' ? 'an administrator' : 'a member';
  const title = 'You have been invited to join an organization';
  const intro = name ? `Someone invited you to join “${name}” on AccessLobby as ${role}.` :
    `Someone invited you to join an organization on AccessLobby as ${role}. Open the invitation to see its name.`;
  const account = `This invitation is for ${invitation.email}. Sign in with the AccessLobby account that uses this address. ` +
    'If you do not have one, create it with this address and confirm it.';
  const until = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(invitation.expiresAt);
  const expiry = `The invitation can be used until ${until} UTC.`;
  const ignore = 'If you did not expect this, you can ignore it. Nothing happens unless you accept.';
  const note = 'The person who created the organization chose its name. AccessLobby has not checked it.';
  const { text, html } = mailLayout({ title, before: [intro, account], button: { label: 'View invitation', link }, after: [expiry, ignore], note });
  return { to: invitation.email, subject: `${title} on AccessLobby`, text, html, messageId: `invitation-${invitation.id}-${attempt}` };
}
