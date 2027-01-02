import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { appClientId } from '@/lib/application-support';
import { accountsHref } from '@/lib/account-links';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { entryRequestNotices, entryRequestPage, parseEntryRequest, personCheckCode, type EntryRequest } from '@/lib/entry-requests';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Ask for access to an app', robots: { index: false, follow: false } };

/** ENT-001: an app that did not let a person in sends them here to ask the people who run it. */
export default async function AskForEntry({ params, searchParams }: {
  params: Promise<{ clientId: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  const [{ clientId }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!appClientId(clientId)) notFound();
  const returnTo = entryRequestPage(clientId);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: EntryRequest | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/entry-requests/${clientId}`); status = response.status;
    if (response.ok) data = parseEntryRequest(await response.json(), clientId);
  } catch { /* An outage must not read as "you may ask". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const title = 'Ask for access', back = <Link className="button button-secondary button-compact" href="/apps">Your apps</Link>;
  if (status === 404) return <AppShell active="apps" title={title} description="To an app you want to use." actions={back}>
    <AvailabilityPanel title="This app cannot be asked here" description="It is not active, or the link is wrong. Ask the people who sent you to it." action={<Link className="button button-secondary" href="/help">Get help</Link>} />
  </AppShell>;
  if (!data) return <AppShell active="apps" title={title} description="To an app you want to use." actions={back}>
    <AvailabilityPanel title="Your access could not be checked" description="Nothing was changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const app = data.application.name, code = <strong>{personCheckCode(data.personId)}</strong>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(entryRequestNotices, query.notice) ? entryRequestNotices[query.notice]! : null;
  const other = <p>Wrong account? <a className="text-link" href={accountsHref(returnTo)}>Switch account</a></p>;
  return <AppShell active="apps" title={title} description={`To ${app}.`} actions={back}>
    {notice && <p className={`context-alert${notice.good ? ' context-success' : ''}`} role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {data.state === 'can_ask' && <SurfaceCard title={`${app} has not let you in yet`}>
      <p>The people who run {app} decide who may enter. Ask them here.</p>
      <ActionForm className="context-form" action={`${returnTo}/ask`} method="post" pendingLabel="Asking…">
        <label htmlFor="entry-name">Your name</label>
        <input id="entry-name" name="name" required minLength={2} maxLength={80} autoComplete="name" aria-describedby="entry-name-help" />
        <small id="entry-name-help">The people who run {app} see this name and your AccessLobby ID, not your email address. If they say no, your name is removed.</small>
        <button className="button button-primary" type="submit">Ask for access</button>
      </ActionForm>{other}
    </SurfaceCard>}
    {data.state === 'waiting' && <SurfaceCard title="Waiting for an answer">
      <p>You asked as {data.name} on <LocalTime value={data.requestedAt} />. The people who run {app} can see your question in AccessLobby. We do not send you a message when they answer.</p>
      <p><strong>Next:</strong> tell the person who runs {app} that you asked, and give them your code {code}. It shows them that the question is yours.</p>
      <p>When they have let you in, check again here or sign in to {app}. A question without an answer ends after 30 days.</p>
      <p><a className="button button-primary" href={returnTo}>Check again</a></p>
      <ActionForm action={`${returnTo}/withdraw`} method="post" pendingLabel="Taking it back…">
        <button className="button button-secondary" type="submit" data-confirm={`Take back your question to ${app}? You can ask again later.`}>Take back my question</button>
      </ActionForm>{other}
    </SurfaceCard>}
    {data.state === 'open' && <SurfaceCard title="You can go in">
      <p>{app} lets you in. If you were in the middle of something there, go back to that page and sign in again.</p>
      {data.launchUrl && <p><a className="button button-primary" href={data.launchUrl} rel="noreferrer">Open {app}</a></p>}
    </SurfaceCard>}
    {data.state === 'declined' && <SurfaceCard title="Not now">
      <p>The people who run {app} said no for now. If you think that is a mistake, speak to them. You can ask again after <LocalTime value={data.askAgainAt} />.</p>{other}
    </SurfaceCard>}
    {data.state === 'closed' && <SurfaceCard title="Not taking new people">
      <p>{app} is not taking new people right now. Ask the people who run it when it opens again.</p>{other}
    </SurfaceCard>}
  </AppShell>;
}
