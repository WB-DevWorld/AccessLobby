import { notLegalOwner } from '@/lib/second-owner';
import Link from 'next/link';
import { LocalTime } from '@/components/local-time';
import { notFound } from 'next/navigation';
import { OwnNameField } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { AccountAccessState, AvailabilityPanel, BrandMark, DataRow, SkipLink, SurfaceCard } from '@/components/ui';
import { OrganizationFacts } from '@/components/organization-facts';
import { RetryButton } from '@/components/retry-button';
import { accountsHref } from '@/lib/account-links';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { currentPersonName } from '@/lib/current-name';
import { currentEmailVerification } from '@/lib/email-verification';
import { isRegistrationOpen } from '@/lib/registration';
import { invitationId, invitationLoginPath, invitationPath, invitationNotices, invitationReportReasons, invitationStateMessage, parseInvitationLink, type InvitationLink } from '@/lib/invitation-links';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Organization invitation', robots: { index: false, follow: false } };

const inviterRoleText = { owner: 'an owner of this organization', administrator: 'an administrator of this organization',
  member: 'now a member of this organization', left: 'no longer in this organization' } as const;

export default async function InvitationPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id: source } = await params;
  if (!invitationId(source)) notFound();
  const id = source.toLowerCase(), identity = await getCurrentIdentity();
  if (identity.state === 'signed-out') {
    const registration = await isRegistrationOpen();
    return <div className="state-page"><SkipLink />
    <header className="state-page-header"><BrandMark /></header><main className="state-panel" id="main-content">
      <h1>Sign in to view invitation</h1><p>Use the AccessLobby account this invitation was sent to. If it came by email, that is the account with the same email address.</p>
      <a className="button button-primary" href={invitationLoginPath(id)!}>Sign in</a>
      {registration && <p>No account yet? <a className="text-link" href={`/auth/login?${new URLSearchParams({ intent: 'register', returnTo: invitationPath(id)! })}`}>Create one with the invited email address</a>. You’ll confirm the address, then come back here.</p>}
    </main></div>;
  }
  if (identity.state !== 'ready') return <AccountAccessState result={identity} />;
  let data: InvitationLink | null = null, response: Response | undefined;
  try { response = await identityApi(`/v1/invitations/${id}`); if (response.ok) data = parseInvitationLink(await response.json(), id); }
  catch { /* Only a current recipient-bound response can populate this page. */ }
  const query = await searchParams;
  const unconfirmed = !data && response?.status === 404 && await currentEmailVerification() === 'unverified';
  const noticeCode = typeof query.notice === 'string' && Object.hasOwn(invitationNotices, query.notice) ? query.notice : null;
  // A copied query string is never evidence of acceptance or decline.
  const notice = data && noticeCode && (noticeCode !== 'accepted' && noticeCode !== 'declined' || data.invitation.status === noticeCode)
      && (noticeCode !== 'reported' || data.invitation.reported)
    ? invitationNotices[noticeCode] : null;
  if (response?.status === 401) return <div className="state-page"><main className="state-panel" id="main-content">
    <h1>Sign in to view invitation</h1><a className="button button-primary" href={invitationLoginPath(id)!}>Sign in</a>
  </main></div>;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} />;
  return <AppShell active="contexts" returnTo={invitationPath(id)!} title="Organization invitation" description="Review this invitation before responding."
    actions={<Link className="button button-secondary button-compact" href="/contexts">Your organizations</Link>}>
    {notice && <p className="context-alert" role={['accepted', 'declined', 'reported'].includes(noticeCode!) ? 'status' : 'alert'}>{notice}</p>}
    {!data ? response?.status === 404 ? <SurfaceCard title="Invitation unavailable">
      <p>This invitation is not available to this account.</p>
      {unconfirmed ? <p>If it was sent to your email address, confirm that address first. <a className="text-link" href={`/auth/login?${new URLSearchParams({ intent: 'verify-email', returnTo: `/invitations/${id}` })}`}>Confirm your email address</a></p> :
        <p>An invitation sent by email opens only for the account that uses that email address. If yours is different, sign in with that account or ask for a new invitation.</p>}
      <a className="text-link" href={accountsHref(`/invitations/${id}`)}>Use a different account</a>
    </SurfaceCard> : <AvailabilityPanel title="Invitation could not be checked" description="Please try again before responding." action={<RetryButton />} /> :
      <SurfaceCard title={data.invitation.organizationName}>
        <p role="status">{invitationStateMessage(data.invitation)}</p>
        {data.invitation.sameNameAsYours && <p className="context-alert" role="note">You already belong to a different organization with this name. Check the details below.</p>}
        <dl>{data.invitation.inviter && <DataRow label="Invited by">{data.invitation.inviter.name ?? 'No name given'}
            {' · '}{inviterRoleText[data.invitation.inviter.role ?? 'left']}</DataRow>}
          <DataRow label="Your role if you join">{data.invitation.role}</DataRow>
          <OrganizationFacts id={data.invitation.organizationId} facts={data.invitation.organization} />
          <DataRow label="Expires"><LocalTime value={data.invitation.expiresAt} /></DataRow></dl>
        {data.invitation.staffImport && <p>{data.invitation.organizationName} manages its members from its own staff directory. If you accept, it can end your membership there at any time, without asking you. Your AccessLobby account stays yours, and it cannot sign in to it.</p>}
        {data.invitation.organization?.typeStatus !== 'verified' && <p className="hero-note">AccessLobby has not checked this organization or the inviter’s name. If you are not sure, ask the person who invited you before you accept.</p>}
        {data.canRespond ? <ActionForm action={`/invitations/${id}/action`} method="post" className="context-form" pendingLabel="Responding…">
          <input type="hidden" name="intent" value="respond-invitation" />
          <OwnNameField id="own-name" name="name" suggested={await currentPersonName()} />
          <label><input type="checkbox" name="confirmResponse" value="yes" required /> I confirm my response to this organization invitation.</label>
          <div className="context-actions"><button className="button button-primary" type="submit" name="decision" value="accept">Accept invitation</button>
            <button className="button button-secondary" type="submit" name="decision" value="decline">Decline invitation</button></div>
        </ActionForm> : data.invitation.status === 'pending' ? <p>You already belong to this organization. Check your organizations for your current membership.</p> : null}
        {data.invitation.status === 'accepted' && <Link className="text-link" href="/contexts">View your organizations</Link>}
      </SurfaceCard>}
    {data && (data.invitation.reported ? <p className="hero-note">You reported this invitation to AccessLobby.</p> :
      <details className="information-details"><summary>Report this invitation</summary>
        <p>Your report goes to AccessLobby’s operators, with your AccessLobby ID.{data.invitation.status === 'pending' && ' It also declines the invitation.'} The organization is not told that you reported it.</p>
        <ActionForm action={`/invitations/${id}/report`} method="post" className="context-form" pendingLabel="Sending report…">
          <fieldset className="choice-group"><legend>What is wrong?</legend>
            {Object.entries(invitationReportReasons).map(([value, label]) => <label key={value}><input type="radio" name="reason" value={value} required /> {label}</label>)}
          </fieldset>
          <button className="button button-secondary" type="submit">Send report</button>
        </ActionForm>
      </details>)}
    <details className="information-details"><summary>About this invitation</summary>
      <p>Only the person it was sent to can respond. The link does not grant membership by itself. App entry and app roles are separate.</p>
      <p>If you accept, the organization’s owners and administrators see that you joined, with the name you give here and your AccessLobby ID. If you decline, they see only that the invitation was declined.</p>
      <p>An owner can later make you an owner too. You would then share the responsibility for the organization’s account. {notLegalOwner}</p>
    </details>
  </AppShell>;
}
