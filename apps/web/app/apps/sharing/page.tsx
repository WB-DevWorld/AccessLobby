import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { outsideAppsEnabled, parseSharingPermissions, sharedItems, sharingNotices, sharingPath, sharingStatus } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'What you share', robots: { index: false, follow: false } };

export default async function SharingPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  if (!outsideAppsEnabled()) notFound();
  const [query, identity] = await Promise.all([searchParams, getCurrentIdentity()]);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={sharingPath} />;
  let data: ReturnType<typeof parseSharingPermissions> = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/sharing-permissions'); status = response.status;
    if (response.ok) data = parseSharingPermissions(await response.json());
  } catch { /* An outage must not read as "nothing shared". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={sharingPath} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={sharingPath} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(sharingNotices, query.notice) ? sharingNotices[query.notice]! : null;
  return <AppShell active="apps" title="What you share" description="Your choices about companies outside AccessLobby, one for each purpose."
    actions={<Link className="button button-secondary button-compact" href="/apps/connected">Connected apps</Link>}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!data ? <AvailabilityPanel title="Your choices could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> :
      !data.permissions.length ? <AvailabilityPanel title="You share nothing with outside companies" description="When an outside app asks for your permission, your answer appears here." /> :
        <section className="context-grid" aria-label="Your choices">
          {data.permissions.map(item => {
            const state = sharingStatus(item.state), purpose = `purpose-${item.applicationId}-${item.purposeCode}`;
            return <SurfaceCard title={item.app} eyebrow={item.company} key={`${item.applicationId}/${item.purposeCode}`}>
              <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
              <p>{state.detail}</p>
              <dl><DataRow label="Purpose"><span id={purpose}>{item.purpose}</span></DataRow>
                {state.stop && <DataRow label={item.state === 'allowed' ? 'Shared' : 'You had allowed'}>{sharedItems(item)}</DataRow>}
                <DataRow label="You decided"><LocalTime value={item.decidedAt} /></DataRow>
                {item.state === 'allowed' && item.askAgainAt && <DataRow label="We ask again by"><LocalTime value={item.askAgainAt} /></DataRow>}
                {item.deletedAt ? <DataRow label="The company says it deleted your details"><LocalTime value={item.deletedAt} /></DataRow> :
                  item.deleteBy && <DataRow label="The company must delete your details by"><LocalTime value={item.deleteBy} /></DataRow>}
                {item.privacyContact && <DataRow label="Ask the company about your data"><a className="text-link" href={`mailto:${item.privacyContact}`}>{item.privacyContact}</a></DataRow>}</dl>
              {state.review && <Link className="text-link" href={`${sharingPath}/${item.applicationId}/${item.purposeCode}`} aria-describedby={purpose}>Review the request from {item.app}</Link>}
              {state.stop && <ActionForm action={`${sharingPath}/action`} method="post" className="context-form" pendingLabel="Stopping…"
                confirmMessage={`Stop sharing with ${item.app}, for this purpose: ${item.purpose} AccessLobby then shares nothing more for it. The company must delete what AccessLobby gave it within 30 days. Orders and other records inside the app stay with the company.`}>
                <input type="hidden" name="applicationId" value={item.applicationId} /><input type="hidden" name="purposeCode" value={item.purposeCode} />
                <button className="button button-danger" type="submit" name="choice" value="withdrawn" aria-describedby={purpose}>Stop sharing with {item.app}</button>
              </ActionForm>}
            </SurfaceCard>;
          })}
        </section>}
    {data?.truncated && <p>Showing your 200 latest choices. Your data download has more.</p>}
    <p>Every answer, with the words you saw, is in <Link className="text-link" href="/identity#your-data">your data download</Link>.</p>
  </AppShell>;
}
