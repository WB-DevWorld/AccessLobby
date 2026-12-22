import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationListingNotices, listingNoticeSucceeded, listingState, parseApplicationListing, type ApplicationListing } from '@/lib/application-directory';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App description and listing', robots: { index: false, follow: false } };

export default async function ApplicationListingPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id } = await params, returnTo = `/apps/manage/${id}/listing`;
  if (!lifecycleUuid(id)) notFound();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationListing | null = null, response: Response | undefined;
  try { response = await identityApi(`/v1/applications/${id}/listing`); } catch { /* Retry below. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  if (response?.ok) { try { data = parseApplicationListing(await response.json()); } catch { /* Do not show unconfirmed details. */ } }
  const back = <Link className="button button-secondary button-compact" href={`/apps/manage/${id}`}>Back to the app</Link>;
  if (!data || data.application.id !== id.toLowerCase()) return <AppShell active="apps" title="Description and listing" description="What people read about your app." actions={back}>
    <AvailabilityPanel title="The listing could not be loaded" description="Your app’s listing has not changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const { application: app, listing } = data, state = listingState(data);
  const { notice: key } = await searchParams, notice = typeof key === 'string' && Object.hasOwn(applicationListingNotices, key) ? applicationListingNotices[key] : null;
  const success = typeof key === 'string' && listingNoticeSucceeded(key), canList = listing.block === null || listing.listed;
  return <AppShell active="apps" title={app.name} description="What people read about your app, and who can find it." actions={back}>
    {notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{notice}</p>}
    <div className="context-grid"><SurfaceCard title="App directory">
      <p><StatusBadge tone={state.tone}>{state.label}</StatusBadge></p>
      <p>{state.detail}{listing.shown && <> <Link className="text-link" href="/directory">See the app directory</Link></>}</p>
      {listing.changedAt && <p className="hero-note">Last changed <LocalTime value={listing.changedAt} />{listing.changedAutomatically ? ', automatically' : ''}.</p>}
    </SurfaceCard>
    <SurfaceCard title="Description and listing">
      {data.canChange ? <ActionForm key={listing.version} className="context-form" action={`/apps/manage/${app.id}/listing/action`} method="post" pendingLabel="Saving…">
        <input type="hidden" name="expectedVersion" value={listing.version} />
        <label htmlFor="listing-description">Short description</label>
        <textarea id="listing-description" name="description" rows={4} minLength={10} maxLength={280} defaultValue={listing.description ?? ''} aria-describedby="listing-description-help" />
        <small id="listing-description-help">10 to 280 characters. Say what people can do with the app. Signed-in people who can see the app read this in their app list.</small>
        {canList ? <>
          <label htmlFor="listing-choice">Public app directory</label>
          <select id="listing-choice" name="listed" defaultValue={String(listing.listed)} aria-describedby="listing-choice-help">
            <option value="false">Do not list this app</option><option value="true">List this app</option>
          </select>
          <small id="listing-choice-help">When listed, anyone can read the app’s name, client ID, description, logo, link and whether it takes new members, without signing in{listing.openToEveryone ? '' : ', whenever AccessLobby opens the directory to visitors'}. Copies made by other sites may remain after you stop listing it.</small>
        </> : <input type="hidden" name="listed" value="false" />}
        <button className="button button-primary" type="submit">Save</button>
      </ActionForm> : <p>{app.status === 'cancelled' ? 'Resubmit this request to change its description.' : 'This app’s listing cannot be changed.'}</p>}
    </SurfaceCard></div>
  </AppShell>;
}
