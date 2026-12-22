import Link from 'next/link';
import { getAvailableApplications } from '@/lib/applications';
import { needsEntryGrant } from '@/lib/application-launch';
import { AppCards } from '@/components/app-cards';
import { SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { SurfaceCard, AvailabilityPanel } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
export async function AvailableApps({ compact = false, initialQuery = '' }: { compact?: boolean; initialQuery?: string }) {
  const [applications, legal] = await Promise.all([getAvailableApplications(), getLegalLinks()]);
  const support = legal.support && <p>Can’t reach them? <SupportContact legal={legal} fallback={null} /> and name the app.</p>;
  return <SurfaceCard title="Listed apps">
    {!applications ? <AvailabilityPanel title="Apps could not be checked" description="Please try again." action={<RetryButton />} /> : applications.length === 0 ? <div className="empty-state"><span aria-hidden="true">▦</span><h3>No apps listed</h3><p>Not every app is listed. Use the sign-in link from the team that runs the app, or ask them for it.</p>{support}</div> : <>
      <AppCards key={initialQuery} applications={applications} compact={compact} initialQuery={initialQuery} />
      {!compact && applications.some(needsEntryGrant) && <section id="getting-in" aria-labelledby="getting-in-heading">
        <h3 id="getting-in-heading">Getting into an app that needs approval</h3>
        <p>Ask the team that runs the app, through its own website or the person who told you about it. Send them your AccessLobby ID so they can let you in. You can copy it from <Link href="/identity">your identity page</Link>.</p>
        {support}
      </section>}
    </>}
    {compact && <Link className="text-link" href="/apps">View apps →</Link>}
  </SurfaceCard>;
}
