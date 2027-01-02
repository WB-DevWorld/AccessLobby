import Link from 'next/link';
import { Suspense } from 'react';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { AccountAccessState, ArrowLink, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { SectionSkeleton } from '@/components/skeleton';
import { OwnerRequestAlert } from '@/components/owner-request-alert';
import { MergeAlert, RecoveryAlert } from '@/components/recovery-alert';
import { AccountTermsNotice } from '@/components/terms-notice';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { EmailVerificationNotice } from '@/components/email-verification-notice';
import { AvailableApps } from '@/components/available-apps';
import { getCurrentIdentity } from '@/lib/current-identity';
import { getContexts, selectedContext } from '@/lib/contexts';
import { getAvailableApplications } from '@/lib/applications';
import { applicationLaunchLink } from '@/lib/application-launch';
import { continueApplication } from '@/lib/application-order';
import { currentPersonName } from '@/lib/current-name';
import { greetingName } from '@/lib/two-step';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your account', robots: { index: false, follow: false } };

async function WorkingContext({ personId }: { personId: string }) {
  const data = await getContexts(personId);
  if (!data) return <SurfaceCard title="Personal & organizations"><AvailabilityPanel title="Memberships could not be checked" description="Try again before acting for an organization." action={<RetryButton />} /></SurfaceCard>;
  const selected = await selectedContext(personId, data.contexts);
  const organizations = data.contexts.filter(context => context.type === 'organization');
  const current = organizations.find(org => org.id === selected);
  // OWN-006: always shown with the organization itself; here only when the freeze is near or has come.
  const nearing = organizations.filter(org => org.secondOwnerDueAt && Date.parse(org.secondOwnerDueAt) <= Date.now() + 30 * 86_400_000),
    frozen = data.suspendedOrganizations?.filter(org => org.frozen && org.role === 'owner') ?? [];
  return <SurfaceCard title="Personal & organizations">
    <p className="selected-context"><span className="context-emblem" aria-hidden="true">◈</span><span><strong>{current?.name ?? 'Personal use'}</strong><small>{current ? `${current.role} · Selected here` : 'Acting for yourself'}</small></span></p>
    {data.invitations.length > 0 && <div className="invitation-notice"><strong>{data.invitations.length} invitation{data.invitations.length === 1 ? '' : 's'} waiting</strong><Link href="/contexts#invitations">Review invitations →</Link></div>}
    {nearing.map(org => <div className="invitation-notice" key={org.id}><strong>{org.name} is frozen on <LocalTime value={org.secondOwnerDueAt!} dateOnly /> unless it has a second owner</strong>
      <Link href={`/organizations/${org.id}#notices`} aria-label={`See what to do: ${org.name}`}>See what to do →</Link></div>)}
    {frozen.map(org => <div className="invitation-notice" key={org.id}><strong>{org.name} is frozen until it has a second owner</strong>
      <Link href={`/organizations/${org.id}`} aria-label={`Add a second owner: ${org.name}`}>Add a second owner →</Link></div>)}
    <p>{organizations.length} organization{organizations.length === 1 ? '' : 's'}</p>
    <ArrowLink href="/contexts">Switch or manage organizations</ArrowLink>
  </SurfaceCard>;
}

/** The one thing most people came for: back into the app they used last. */
async function ContinueToApp() {
  const app = continueApplication(await getAvailableApplications() ?? []);
  return app ? <a className="button button-primary" href={applicationLaunchLink(app)!} rel="noreferrer">Continue to {app.name}</a> :
    <Link className="button button-primary" href="/apps">See your apps</Link>;
}

export default async function Account() {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/account" />;
  const name = greetingName(await currentPersonName());
  return <AppShell active="overview" title="Your account" description="Your apps and organizations." personStatus={identity.person.status}>
    <RecoveryAlert person={identity.person} />
    <MergeAlert person={identity.person} />
    <OwnerRequestAlert person={identity.person} />
    <Suspense fallback={null}><EmailVerificationNotice /></Suspense>
    <Suspense fallback={null}><AccountTermsNotice /></Suspense>
    <section className="identity-hero compact-identity">
      <div className="identity-avatar" aria-hidden="true">{name ? name.slice(0, 1).toUpperCase() : 'AL'}</div>
      <div className="identity-hero-copy"><h2>{name ? `Hello, ${name}` : <>You&apos;re signed in</>}</h2><p>One account for your apps. Choose where to go.</p></div>
      <div className="hero-continue"><Suspense fallback={null}><ContinueToApp /></Suspense></div>
    </section>
    <section className="dashboard-grid account-overview">
      <Suspense fallback={<SectionSkeleton label="Loading available apps" />}><AvailableApps compact /></Suspense>
      <Suspense fallback={<SectionSkeleton label="Loading organizations and invitations" rows={2} />}><WorkingContext personId={identity.person.id} /></Suspense>
      {/* While the cards above still load, these links stand in view. Loading four more pages ahead then added up to 15 KB, by chance. */}
      <SurfaceCard title="Useful next steps"><div className="action-list"><ArrowLink prefetch={false} href="/identity">View identity</ArrowLink><ArrowLink prefetch={false} href="/security">Review app sessions</ArrowLink><ArrowLink prefetch={false} href="/recovery">Recovery & help</ArrowLink><ArrowLink prefetch={false} href="/help">Get help</ArrowLink></div></SurfaceCard>
      <SurfaceCard title="Your AccessLobby ID">
        <CopyIdentifier label="AccessLobby ID" value={identity.person.id} description="Give this to an app’s team if they ask for it." /></SurfaceCard>
    </section>
    <div id="sign-out" className="account-sign-out"><span>Finished here?</span><Link className="text-link" href="/sign-out">Choose how to sign out →</Link></div>
  </AppShell>;
}
