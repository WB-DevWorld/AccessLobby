import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { accountAppAccessReasonText, accountApplicationAccessPath, parseAccountApplicationAccess, type AccountApplicationAccess } from '@/lib/account-application-access';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'My app access', robots: { index: false, follow: false } };

export default async function MyAppAccess({ searchParams }: { searchParams: Promise<{ after?: string | string[] }> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/apps/access" />;
  const query = await searchParams, path = accountApplicationAccessPath(query.after);
  let data: AccountApplicationAccess | null = null, response: Response | undefined;
  if (path) {
    try { response = await identityApi(path); if (response.status === 200) data = parseAccountApplicationAccess(await response.json()); }
    catch { /* Never substitute cached access decisions. */ }
  }
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo="/apps/access" />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo="/apps/access" />;
  return <AppShell active="apps" title="My app access" description="Your individual app entry grants."
    actions={<Link className="button button-secondary button-compact" href="/apps">Browse apps</Link>}>
    {!path || response?.status === 400 ? <p className="context-alert" role="alert">Use a valid access page link. <Link className="text-link" href="/apps/access">First page</Link></p> : !data ?
      <AvailabilityPanel title="App access could not be checked" description="Try again to see your current grants." action={<RetryButton />} /> : <>
      {!data.grants.length ? <p>No individual app grants on this page.</p> : <section className="context-grid" aria-label="Your app entry grants">
        {data.grants.map(row => <SurfaceCard title={row.application.name} key={row.application.id}>
          <p role="status"><strong>{accountAppAccessReasonText[row.reason]}</strong></p>
          <dl><DataRow label="Individual grant">{row.grant.status}</DataRow><DataRow label="Expiry">{row.grant.expiresAt ?
            <time dateTime={row.grant.expiresAt}>{new Date(row.grant.expiresAt).toLocaleString('en-GB', { timeZone: 'UTC' })} UTC</time> : 'No expiry'}</DataRow>
          {row.grant.revokedAt && <DataRow label="Revoked"><time dateTime={row.grant.revokedAt}>{new Date(row.grant.revokedAt).toLocaleString('en-GB', { timeZone: 'UTC' })} UTC</time></DataRow>}</dl>
          {row.launchUrl && <a className="button button-primary" href={row.launchUrl} rel="noreferrer">Open app</a>}
        </SurfaceCard>)}
      </section>}
      <div className="context-actions" role="group" aria-label="App access pagination">
        {data.nextCursor && <Link className="button button-secondary" href={`/apps/access?after=${encodeURIComponent(data.nextCursor)}`}>Next page</Link>}
        {query.after && <Link className="text-link" href="/apps/access">First page</Link>}
      </div>
    </>}
    <details className="information-details"><summary>What these grants cover</summary>
      <p>These are your stored individual entry assignments, including expired and revoked grants. Some apps allow every signed-in person to enter.</p>
      <p>App roles, resource permissions and OAuth consent are managed separately. Entry and launch availability are checked again when you use an app.</p>
    </details>
  </AppShell>;
}
