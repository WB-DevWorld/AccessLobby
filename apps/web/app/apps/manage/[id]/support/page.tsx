import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { applicationSupportNotices, parseApplicationSupport, type ApplicationSupport } from '@/lib/application-support';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App support contact', robots: { index: false, follow: false } };

/** DEV-004. */
export default async function ApplicationSupportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/support`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationSupport | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/support`); status = response.status;
    if (response.ok) data = parseApplicationSupport(await response.json(), id);
  } catch { /* Never show an unavailable contact as none. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(applicationSupportNotices, query.notice) ? query.notice : null, saved = notice === 'saved';
  const message = notice && <p className={`context-alert${saved ? ' context-success' : ''}`} role={saved ? 'status' : 'alert'}>{applicationSupportNotices[notice]}</p>;
  if (!data) return <AppShell active="apps" title="Support contact" description="Where people get help with your app." actions={back}>{message}
    <AvailabilityPanel title="The support contact could not be checked" description="Try again." action={<RetryButton />} />
  </AppShell>;
  const shown = data.contact?.replace(/^mailto:/, '') ?? '';
  return <AppShell active="apps" title="Support contact" description={data.application.name} actions={back}>
    {message}
    {data.hidden && <p className="context-alert" role="alert">This page is not on your app’s current site, so people do not see it. Enter a new contact.</p>}
    <SurfaceCard title="Where people get help">
      <p>People who choose Help while signing in to your app see this. It is public.</p>
      {data.canChange ? <ActionForm className="context-form" action={`${returnTo}/action`} method="post" pendingLabel="Saving…">
        <input type="hidden" name="expectedVersion" value={data.version} />
        <label htmlFor="support-contact">Email address or web page</label>
        <input id="support-contact" name="contact" defaultValue={shown} maxLength={2048} autoCapitalize="none" spellCheck={false} aria-describedby="support-contact-help" />
        <small id="support-contact-help">A page must be on {data.siteHost} or the site above it. Use a team address, not a personal one. Leave this empty to show no contact.</small>
        <button className="button button-primary" type="submit">Save contact</button>
      </ActionForm> : <p>{shown || 'No contact is set.'}</p>}
      {data.updatedAt && <p>Last changed <LocalTime value={data.updatedAt} />.</p>}
      <p><Link className="text-link" href={`/help/app/${data.application.clientId}`}>See what people see</Link></p>
    </SurfaceCard>
  </AppShell>;
}
