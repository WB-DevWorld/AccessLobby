import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationRequestNotices, applicationRequestsPath as path, parseApplicationRequests, type ApplicationRequests,
  type WaitingApplication } from '@/lib/application-requests';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Requests for your apps', robots: { index: false, follow: false } };

function WaitingCard({ app }: { app: WaitingApplication }) {
  return <SurfaceCard title={app.name}>
    <p>Oldest request: <LocalTime value={app.oldestAt} /></p>
    <div className="context-actions">
      {app.people > 0 && <Link className="button button-secondary" href={`/apps/manage/${app.id}/grants#asked`}>
        {app.people === 1 ? 'Answer 1 person' : `Answer ${app.people} people`}<span className="sr-only"> for {app.name}</span></Link>}
      {app.services > 0 && <Link className="button button-secondary" href={`/apps/manage/${app.id}/agents`}>
        {app.services === 1 ? 'Answer 1 service or AI agent' : `Answer ${app.services} services and AI agents`}<span className="sr-only"> for {app.name}</span></Link>}
    </div>
  </SurfaceCard>;
}

function EmailChoice({ email }: { email: ApplicationRequests['email'] }) {
  const on = email.address !== null;
  return <SurfaceCard title="Email about new requests">
    <p role="status">{email.failedAt ? <StatusBadge tone="warning">Stopped</StatusBadge> : on ? <StatusBadge tone="success">On</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>}{' '}
      {email.failedAt ? <>{email.address} did not accept our email. Turn it on again once that address works.</> :
        on ? <>We write to {email.address}, at most once an hour.</> : <>We can write to your confirmed sign-in address, at most once an hour.</>}</p>
    {!email.sending && <p>AccessLobby’s email is not switched on yet, so nothing is sent for now. Your choice is kept, and requests always show on this page.</p>}
    <p>The email says which app and how many. It never says who asked. AccessLobby keeps your address for this only while it is on.</p>
    <div className="context-actions">
      {(!on || email.failedAt) && <ActionForm action={`${path}/email`} method="post" pendingLabel="Turning on…">
        <input type="hidden" name="email" value="on" /><button className="button button-primary" type="submit">{on ? 'Turn on again' : 'Email me'}</button></ActionForm>}
      {on && <ActionForm action={`${path}/email`} method="post" pendingLabel="Turning off…">
        <input type="hidden" name="email" value="off" /><button className="button button-secondary" type="submit">Turn off</button></ActionForm>}
    </div>
  </SurfaceCard>;
}

/** NOTE-002. One read for the whole page. The answers are given on each app's own pages. */
export default async function ApplicationRequestsPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  const [query, identity] = await Promise.all([searchParams, getCurrentIdentity()]);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  let data: ApplicationRequests | null = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/application-requests'); status = response.status;
    if (response.ok) data = parseApplicationRequests(await response.json());
  } catch { /* An outage must not read as "nothing waits". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={path} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(applicationRequestNotices, query.notice) ? applicationRequestNotices[query.notice]! : null;
  const shell = { active: 'apps' as const, title: 'Requests for your apps', description: 'People, services and AI agents that wait for your answer.',
    actions: <Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link> };
  const message = notice && <p className={`context-alert${notice.good ? ' context-success' : ''}`} role={notice.good ? 'status' : 'alert'}>{notice.text}</p>;
  if (!data) return <AppShell {...shell}>{message}<AvailabilityPanel title="Your requests could not be checked" description="Try again." action={<RetryButton />} /></AppShell>;
  return <AppShell {...shell}>
    {message}
    {data.applications.length > 0 ? <section className="context-grid" aria-label="Apps with requests">{data.applications.map(app => <WaitingCard app={app} key={app.id} />)}</section> :
      <SurfaceCard title="Nothing waits for you"><p>When someone asks to use an app you manage, it shows here.</p></SurfaceCard>}
    {data.truncated && <p>These are the 100 apps that have waited longest. Answer some to see the rest.</p>}
    {(data.email.available || data.email.address !== null) && <EmailChoice email={data.email} />}
  </AppShell>;
}
