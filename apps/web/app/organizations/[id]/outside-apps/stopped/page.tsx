import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { companyPath } from '@/lib/company-checks';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { outsideAppsEnabled, sharingAppId } from '@/lib/sharing-permissions';
import { parseSharingStops, stopNotices, stoppedPath, stopValue, toDelete, type SharingStops } from '@/lib/sharing-stops';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'People who stopped sharing', robots: { index: false, follow: false } };

export default async function StoppedPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  if (!outsideAppsEnabled()) notFound();
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!sharingAppId(id)) notFound();
  const returnTo = stoppedPath(id);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: SharingStops | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/organizations/${id}/sharing-stops`); status = response.status;
    if (response.ok) data = parseSharingStops(await response.json(), id);
  } catch { /* An outage must not read as "nothing to delete". */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(stopNotices, query.notice) ? stopNotices[query.notice]! : null;
  return <AppShell active="contexts" title="People who stopped sharing" description="Delete what AccessLobby gave your company about them, then say so here."
    actions={<Link className="button button-secondary button-compact" href={companyPath(id)}>Back to your apps</Link>}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!data ? <AvailabilityPanel title="The list could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> :
      !data.stops.length ? <AvailabilityPanel title="Nothing to delete" description="When a person or their organization stops sharing with one of your apps, or a member leaves, the private ID appears here." /> :
        <SurfaceCard title="To delete">
          <p>You have {data.deletionDays} days from the day sharing stopped. Keep only what a law makes you keep. A person stops, an organization stops for its members, or a member leaves it. AccessLobby does not say why.</p>
          <ActionForm action={`${returnTo}/action`} method="post" className="context-form" pendingLabel="Saving…"
            confirmMessage="Confirm that your company deleted what the chosen lines name? The people concerned see this, and it cannot be taken back.">
            <ul className="stop-list">{data.stops.map(stop => {
              const value = stopValue(stop);
              return <li key={value}><input type="checkbox" id={value} name="stop" value={value} /><label htmlFor={value}>
                <strong className="stop-subject">{stop.subject}</strong>
                <span>{stop.app}, {stop.purposeCode} · {toDelete(stop)}</span>
                <span>Stopped <LocalTime value={stop.stoppedAt} /> · {stop.overdue ? 'Late: was due' : 'Delete by'} <LocalTime value={stop.deleteBy} /></span></label></li>;
            })}</ul>
            <button className="button button-primary" type="submit">We deleted the chosen ones</button>
          </ActionForm>
          {data.truncated && <p>Showing the 100 oldest. Confirm these to see more.</p>}
        </SurfaceCard>}
  </AppShell>;
}
