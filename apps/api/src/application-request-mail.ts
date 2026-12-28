import { randomUUID } from 'node:crypto';
import { hasContactDetails } from './inviter-name.js';
import { mailLayout } from './mail-layout.js';
import type { MailMessage } from './mail-sender.js';

export interface NewRequests { name: string; people: number; services: number }
const listed = 5;
const count = (n: number, one: string, many: string) => n ? [`${n} ${n === 1 ? one : many}`] : [];

/**
 * NOTE-002. Says for which apps, and how many. Never who asked or why: that is
 * for the signed-in page. A name with a link or an address in it is left out,
 * so nobody can use AccessLobby's email to send their own message.
 */
export function applicationRequestMail(email: string, apps: NewRequests[], webOrigin: string): MailMessage {
  const title = 'Someone asked to use an app you manage';
  const lines = apps.slice(0, listed).map(app => `${hasContactDetails(app.name) ? 'One of your apps' : app.name}: ` +
    [...count(app.people, 'person', 'people'), ...count(app.services, 'service or AI agent', 'services or AI agents')].join(', '));
  if (apps.length > listed) lines.push(`And ${count(apps.length - listed, 'more app', 'more apps')[0]}`);
  const layout = mailLayout({ title, before: ['New requests wait for your answer:', ...lines],
    button: { label: 'See the requests', link: new URL('/apps/manage/requests', webOrigin).href },
    after: ['Nobody gets in until you say yes.'],
    note: 'You asked AccessLobby for this email. You can turn it off on the same page. We send at most one in an hour.' });
  return { to: email, subject: 'New requests for your apps on AccessLobby', ...layout, messageId: `app-requests-${randomUUID()}` };
}
