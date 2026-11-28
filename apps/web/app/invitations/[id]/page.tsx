import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { AccountAccessState, AvailabilityPanel, BrandMark, DataRow, SkipLink, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { invitationId, invitationLoginPath, invitationNotices, invitationStateText, parseInvitationLink, type InvitationLink } from '@/lib/invitation-links';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Organization invitation', robots: { index: false, follow: false } };

export default async function InvitationPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id: source } = await params;
  if (!invitationId(source)) notFound();
  const id = source.toLowerCase(), identity = await getCurrentIdentity();
  if (identity.state === 'signed-out') return <div className="state-page"><SkipLink />
    <header className="state-page-header"><BrandMark /></header><main className="state-panel" id="main-content">
      <h1>Sign in to view invitation</h1><p>Use the AccessLobby account this invitation was sent to.</p>
      <Link className="button button-primary" href={invitationLoginPath(id)!}>Sign in</Link>
    </main></div>;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} />;
  let data: InvitationLink | null = null, response: Response | undefined;
  try { response = await identityApi(`/v1/invitations/${id}`); if (response.ok) data = parseInvitationLink(await response.json(), id); }
  catch { /* Only a current recipient-bound response can populate this page. */ }
  const query = await searchParams;
  const noticeCode = typeof query.notice === 'string' && Object.hasOwn(invitationNotices, query.notice) ? query.notice : null;
  // A copied query string is never evidence of acceptance or decline.
  const notice = data && noticeCode && (noticeCode !== 'accepted' && noticeCode !== 'declined' || data.invitation.status === noticeCode)
    ? invitationNotices[noticeCode] : null;
  if (response?.status === 401) return <div className="state-page"><main className="state-panel" id="main-content">
    <h1>Sign in to view invitation</h1><Link className="button button-primary" href={invitationLoginPath(id)!}>Sign in</Link>
  </main></div>;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} />;
  return <AppShell active="contexts" title="Organization invitation" description="Review this invitation before responding."
    actions={<Link className="button button-secondary button-compact" href="/contexts">Your organizations</Link>}>
    {notice && <p className="context-alert" role={query.notice === 'accepted' || query.notice === 'declined' ? 'status' : 'alert'}>{notice}</p>}
    {!data ? response?.status === 404 ? <SurfaceCard title="Invitation unavailable">
      <p>This invitation is not available to this account.</p><Link className="text-link" href={`/auth/login?intent=switch&${new URLSearchParams({ returnTo: `/invitations/${id}` })}`}>Use a different account</Link>
    </SurfaceCard> : <AvailabilityPanel title="Invitation could not be checked" description="Please try again before responding." action={<RetryButton />} /> :
      <SurfaceCard title={data.invitation.organizationName}>
        <p role="status">{invitationStateText[data.invitation.status]}</p>
        <dl><DataRow label="Organization role">{data.invitation.role}</DataRow>
          <DataRow label="Expires"><time dateTime={data.invitation.expiresAt}>{new Date(data.invitation.expiresAt).toLocaleString('en-GB', { timeZone: 'UTC' })} UTC</time></DataRow></dl>
        {data.canRespond ? <ActionForm action={`/invitations/${id}/action`} method="post" className="context-form" pendingLabel="Responding…">
          <input type="hidden" name="intent" value="respond-invitation" />
          <label><input type="checkbox" name="confirmResponse" value="yes" required /> I confirm my response to this organization invitation.</label>
          <div className="context-actions"><button className="button button-primary" type="submit" name="decision" value="accept">Accept invitation</button>
            <button className="button button-secondary" type="submit" name="decision" value="decline">Decline invitation</button></div>
        </ActionForm> : data.invitation.status === 'pending' ? <p>You already belong to this organization. Check your organizations for your current membership.</p> : null}
        {data.invitation.status === 'accepted' && <Link className="text-link" href="/contexts">View your organizations</Link>}
      </SurfaceCard>}
    <details className="information-details"><summary>About this invitation</summary>
      <p>Only the invited AccessLobby person can respond. The link does not grant membership by itself. App entry and app roles are separate.</p>
    </details>
  </AppShell>;
}
