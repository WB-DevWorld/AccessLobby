import type { MailMessage } from './mail-sender.js';
import { hasContactDetails } from './inviter-name.js';
import { dark, font, light } from './mail-tokens.js';

const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** Anyone can create an organization with any name, so a name must not turn
 * AccessLobby's email into someone else's advertisement or phishing message.
 * One that carries a link, an address or a phone number is left out. */
export function mailableOrganizationName(name: string): string | null {
  return name.length > 80 || hasContactDetails(name) ? null : name;
}

/** The one look of AccessLobby's emails. Every value is escaped here. */
export function mailLayout(title: string, before: string[], button: { label: string; href: string }, after: string[], note: string): string {
  const p = (value: string, space = 12) => `<p style="margin:0 0 ${space}px;overflow-wrap:anywhere">${escape(value)}</p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escape(title)}</title>
<style>
@media (prefers-color-scheme: dark) {
  .al-page { background: ${dark['canvas']} !important; color: ${dark['text']} !important; }
  .al-card { background: ${dark['surface']} !important; border-color: ${dark['border-strong']} !important; }
  .al-button { background: ${dark['action-primary']} !important; color: ${dark['on-action-primary']} !important; }
  .al-note { color: ${dark['text-muted']} !important; border-color: ${dark['border-strong']} !important; }
}
</style>
</head>
<body class="al-page" style="margin:0;padding:24px;background:${light['canvas']};color:${light['text']};font-family:${font};font-size:16px;line-height:1.5">
<div class="al-card" style="max-width:520px;margin:0 auto;padding:32px;background:${light['surface']};border:1px solid ${light['border-strong']};border-radius:16px">
<p style="margin:0 0 20px;font-size:28px;font-weight:bold;line-height:1.2">AccessLobby</p>
<h1 style="margin:0 0 12px;font-size:20px">${escape(title)}</h1>
${before.map((line, index) => p(line, index === before.length - 1 ? 24 : 12)).join('\n')}
<p style="margin:0 0 24px"><a class="al-button" href="${escape(button.href)}" style="display:inline-block;padding:12px 24px;background:${light['action-primary']};color:${light['on-action-primary']};border-radius:10px;font-weight:bold;text-decoration:none">${escape(button.label)}</a></p>
${after.map((line, index) => p(line, index === after.length - 1 ? 24 : 12)).join('\n')}
<p class="al-note" style="margin:0;padding-top:16px;border-top:1px solid ${light['border-strong']};color:${light['text-muted']};font-size:14px">${escape(note)}</p>
</div>
</body>
</html>
`;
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
  const text = ['AccessLobby', title, intro, account, `View invitation:\n${link}`, expiry, ignore, note].join('\n\n') + '\n';
  const html = mailLayout(title, [intro, account], { label: 'View invitation', href: link }, [expiry, ignore], note);
  return { to: invitation.email, subject: `${title} on AccessLobby`, text, html, messageId: `invitation-${invitation.id}-${attempt}` };
}
