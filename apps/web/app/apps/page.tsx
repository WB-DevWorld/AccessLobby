import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { AvailableApps } from '@/components/available-apps';
import { AccountAccessState } from '@/components/ui';
import { favouriteNotices, favouriteNoticeSucceeded } from '@/lib/application-favourites';
import { getCurrentIdentity } from '@/lib/current-identity';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Apps', robots: { index: false, follow: false } };
export default async function AppsPage({ searchParams }: { searchParams: Promise<{ notice?: string; q?: string | string[]; favourite?: string | string[] }> }) {
  const { notice, q, favourite } = await searchParams;
  if (notice) redirect(`/apps/manage?notice=${encodeURIComponent(notice)}`);
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/apps" />;
  const change = typeof favourite === 'string' && Object.hasOwn(favouriteNotices, favourite) ? favourite : null;
  return <AppShell active="apps" title="Your apps" description="Find a connected app or check which apps have granted you access." personStatus={identity.person.status}>
    {change && <p className={`context-alert${favouriteNoticeSucceeded(change) ? ' context-success' : ''}`} role={favouriteNoticeSucceeded(change) ? 'status' : 'alert'}>{favouriteNotices[change]}</p>}
    {q !== undefined && (typeof q !== 'string' || q.length > 80) ?
      <p className="context-alert" role="alert">Use one app name of up to 80 characters. <Link href="/apps">Clear search</Link></p> :
      <AvailableApps initialQuery={q} />}
    <p><Link className="text-link" href="/apps/connected">Connected apps and Disconnect</Link> · <Link className="text-link" href="/apps/access">Review my app entry grants</Link></p>
    <div className="developer-link"><strong>Manage an application?</strong><Link className="button button-secondary" href="/apps/manage">Developer tools →</Link></div>
  </AppShell>;
}
