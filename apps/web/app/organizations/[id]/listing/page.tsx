import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { directoryOrganizationHref } from '@/components/directory-entry';
import { DirectoryVisibilitySection } from '@/components/directory-visibility';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { organizationListingNotices, organizationListingState, organizationListingSucceeded, parseOrganizationListing, type OrganizationListing } from '@/lib/organization-listing';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Public listing', robots: { index: false, follow: false } };

/** DIR-004: whether the public can find this organization, and what they read. */
export default async function OrganizationListingPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = workspacePath(id)!, returnTo = `${path}/listing`;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: OrganizationListing | null = null, response: Response | undefined;
  try { response = await identityApi(`/v1/organizations/${id}/listing`); } catch { /* Retry below. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (response?.ok) { try { data = parseOrganizationListing(await response.json(), id); } catch { /* Do not show unconfirmed details. */ } }
  const shell = (children: React.ReactNode) => <AppShell active="contexts" returnTo={returnTo} title="Public listing" description="Whether people outside can find this organization, and what they read."
    actions={<Link className="button button-secondary button-compact" href={path}>Back to the organization</Link>}>{children}</AppShell>;
  if (response?.status === 403) return shell(<AvailabilityPanel title="You cannot see this page" description="Only the organization’s owners and administrators can see its public listing. Ask one of them." />);
  if (!data) return shell(<AvailabilityPanel title="The listing could not be loaded" description="The listing has not changed. Try again." action={<RetryButton />} />);
  const { listing, visibility } = data, state = organizationListingState(data);
  const { notice: key } = await searchParams, notice = typeof key === 'string' && Object.hasOwn(organizationListingNotices, key) ? organizationListingNotices[key] : null;
  const success = typeof key === 'string' && organizationListingSucceeded(key);
  return shell(<>
    {notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{notice}</p>}
    <div className="context-grid"><SurfaceCard title="Public directory">
      <p><StatusBadge tone={state.tone}>{state.label}</StatusBadge></p>
      <p>{state.detail}{listing.listed && listing.publicId && <> <Link className="text-link" href={directoryOrganizationHref(listing.publicId)} prefetch={false}>See the public page</Link></>}</p>
      {listing.changedAt && <p className="hero-note">Last changed <LocalTime value={listing.changedAt} />.</p>}
    </SurfaceCard>
    <SurfaceCard title="Description and listing">
      {data.canChange ? <ActionForm key={listing.version} className="context-form" action={`${returnTo}/action`} method="post" pendingLabel="Saving…">
        <input type="hidden" name="expectedVersion" value={listing.version} />
        <label htmlFor="listing-description">Short description</label>
        <textarea id="listing-description" name="description" rows={4} minLength={10} maxLength={280} defaultValue={listing.description ?? ''} aria-describedby="listing-description-help" />
        <small id="listing-description-help">10 to 280 characters. Say what the organization does. Links, email addresses and phone numbers are not accepted.</small>
        {listing.blocked ? <input type="hidden" name="listed" value="false" /> : <>
          <label htmlFor="listing-choice">Public directory</label>
          <select id="listing-choice" name="listed" defaultValue={String(listing.listed)} aria-describedby="listing-choice-help">
            <option value="false">Do not list this organization</option><option value="true">List this organization</option>
          </select>
          <small id="listing-choice-help">When listed, anyone can read the organization’s name, type, business category, this description and its listed apps, without signing in{listing.openToEveryone ? '' : ', whenever AccessLobby opens the directory to visitors'}. Members, contacts and the organization ID are never shown. Copies made by other sites may remain after you stop listing it.</small>
        </>}
        <button className="button button-primary" type="submit">Save</button>
      </ActionForm> : <><p>{listing.description ?? 'There is no description yet.'}</p><p className="hero-note">Only an organization owner can change this.</p></>}
    </SurfaceCard></div>
    {visibility && (listing.listed || Object.values(visibility.current).some(total => total !== 0)) && <DirectoryVisibilitySection data={visibility} subject="organization" />}
  </>);
}
