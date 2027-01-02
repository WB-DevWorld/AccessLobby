import { notLegalOwner, whySecondOwner } from '@/lib/second-owner';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { OwnerRequestAlert } from '@/components/owner-request-alert';
import { OrganizationTabs } from '@/components/organization-tabs';
import { notFound } from 'next/navigation';
import { MemberLabel, MemberListVisibilityForm, MemberName, OwnNameCard } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { AccountAccessState, ArrowLink, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { companyPath } from '@/lib/company-checks';
import { OrganizationAccountMerges } from '@/components/organization-account-merges';
import { capabilityLabels } from '@/lib/company-access';
import { loadMemberJobs, loadParticipants } from '@/lib/company-governance';
import { loadOrganizationMerges, organizationMergeNotices } from '@/lib/organization-account-merges';
import { loadOrganizationNotices, noticeCount, type NoticesLoad } from '@/lib/organization-notices';
import { contextError, contextNotice } from '@/lib/context-errors';
import { billingEnabled, billingPath } from '@/lib/billing';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { InviterNameField } from '@/components/inviter-name-field';
import { InvitationShareLink } from '@/components/invitation-share-link';
import { EmailInvitationsCard } from '@/components/email-invitations';
import { OrganizationContactsCard } from '@/components/organization-contacts';
import { OrganizationFrozen } from '@/components/organization-frozen';
import { OrganizationSuspended } from '@/components/organization-suspended';
import { OrganizationProfileCard } from '@/components/organization-profile';
import { loadEmailInvitations } from '@/lib/email-invitations';
import { currentPersonName } from '@/lib/current-name';
import { memberLabel } from '@/lib/member-names';
import { invitationUrl } from '@/lib/invitation-links';
import { departuresPath } from '@/lib/organization-departures';
import { memberChangeHref, memberChangeLabels } from '@/lib/member-changes';
import { origin } from '@/lib/oidc';
import { ownerRequestPath } from '@/lib/owner-requests';
import { getLegalLinks } from '@/lib/legal-links';
import { loadSuspendedStanding } from '@/lib/organization-suspension';
import { workAppsPath } from '@/lib/organization-sharing';
import { outsideAppsEnabled } from '@/lib/sharing-permissions';
import { applicationTransferNotices, parseIncomingTransfers, type ApplicationTransfer } from '@/lib/application-transfers';
import { parseOrganizationMoves, type OrganizationMoves } from '@/lib/application-moves';
import { MoveDetails, MoveNotice } from '@/components/application-moves';
import { invitationState, loadOrganizationOverview, loadOrganizationMembers, loadOrganizationInvitations,
  parseWorkspaceQuery, workspaceHref, workspacePath, workspaceUuid, type InvitationFilters, type MemberFilters,
  type OrganizationInvitation, type OrganizationRole } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Personal & organizations', robots: { index: false, follow: false } };
const invitationLabels = { pending: 'Pending', expired: 'Expired', accepted: 'Accepted', declined: 'Declined', revoked: 'Revoked' };

function MemberFiltersForm({ id, value }: { id: string; value: MemberFilters }) {
  return <form method="get" action={workspacePath(id)!} className="context-form" aria-label="Find organization members">
    <input type="hidden" name="section" value="members" />
    <label htmlFor="member-role-filter">Filter members by role</label>
    <select name="role" id="member-role-filter" defaultValue={value.role ?? ''}>
      <option value="">All roles</option><option value="owner">Owner</option>
      <option value="administrator">Administrator</option><option value="member">Member</option>
    </select>
    <label htmlFor="member-name-filter">Name contains</label>
    <input name="name" id="member-name-filter" type="search" maxLength={80} defaultValue={value.name ?? ''} autoComplete="off" />
    <label htmlFor="member-person-filter">AccessLobby ID starts with</label>
    <input name="personIdPrefix" id="member-person-filter" minLength={4} maxLength={36} pattern="[0-9a-fA-F\-]{4,36}" defaultValue={value.personIdPrefix ?? ''} />
    <div className="context-actions"><button className="button button-secondary" type="submit">Find members</button>
      <Link className="text-link" href={workspaceHref(id, 'members')!}>Reset member filters</Link></div>
  </form>;
}

function InvitationFiltersForm({ id, value }: { id: string; value: InvitationFilters }) {
  return <form method="get" action={workspacePath(id)!} className="context-form" aria-label="Find organization invitations">
    <input type="hidden" name="section" value="invitations" />
    {value.invitationId && <input type="hidden" name="invitationId" value={value.invitationId} />}
    <label htmlFor="invitation-status-filter">Invitation status</label>
    <select name="status" id="invitation-status-filter" defaultValue={value.status ?? ''}>
      <option value="">All statuses</option><option value="pending">Pending</option><option value="expired">Expired</option>
      <option value="accepted">Accepted</option><option value="declined">Declined</option><option value="revoked">Revoked</option>
    </select>
    <label htmlFor="invitation-role-filter">Invited role</label>
    <select name="role" id="invitation-role-filter" defaultValue={value.role ?? ''}>
      <option value="">All invited roles</option><option value="administrator">Administrator</option><option value="member">Member</option>
    </select>
    <label htmlFor="invitation-person-filter">AccessLobby ID starts with</label>
    <input name="personIdPrefix" id="invitation-person-filter" minLength={4} maxLength={36} pattern="[0-9a-fA-F\-]{4,36}" defaultValue={value.personIdPrefix ?? ''} />
    <div className="context-actions"><button className="button button-secondary" type="submit">Find invitations</button>
      <Link className="text-link" href={workspaceHref(id, 'invitations')!}>Reset invitation filters</Link></div>
  </form>;
}

function CreateInvitation({ id, name, role, legacy }: { id: string; name: string; role: Exclude<OrganizationRole, 'member'>; legacy: boolean }) {
  return <>
    <p>Invite someone to <strong>{name}</strong> using their AccessLobby ID. They’ll find the invitation in their account for seven days. Share the invitation link with them if needed.</p>
    <ActionForm className="context-form" action={legacy ? '/contexts/action' : `${workspacePath(id)}/invitations/action`} method="post">
      <input type="hidden" name="intent" value={legacy ? 'invite' : 'create'} />
      {legacy && <input type="hidden" name="organizationId" value={id} />}
      <label htmlFor="invite-person">AccessLobby ID</label><input id="invite-person" name="personId" type="text" required pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}" />
      <label htmlFor="invite-role">Organization role</label><select id="invite-role" name="role">
        <option value="member">Member</option>{role === 'owner' && <option value="administrator">Administrator</option>}
      </select>
      <InviterNameField id="invite-name" />
      <button className="button button-primary" type="submit">Create invitation</button>
    </ActionForm>
  </>;
}

function InvitationRow({ id, item, legacy }: { id: string; item: OrganizationInvitation; legacy: boolean }) {
  const state = invitationState(item) === 'pending' && Date.parse(item.expiresAt) <= Date.now() ? 'expired' : invitationState(item);
  const href = invitationUrl(origin(), item.id);
  return <li>
    <div><MemberName organizationId={id} id={item.personId} /> · {item.role}<br /><strong>{invitationLabels[state]}</strong></div>
    <p>Expires <LocalTime value={item.expiresAt} /></p>
    {!legacy && <p>Created <LocalTime value={item.createdAt} />
      {item.decidedAt && <> · Recorded decision <LocalTime value={item.decidedAt} /></>}</p>}
    {state === 'pending' && href && <InvitationShareLink href={href} />}
    {state === 'pending' && item.canRevoke && <ActionForm action={legacy ? '/contexts/action' : `${workspacePath(id)}/invitations/action`} method="post">
      <input type="hidden" name="intent" value="revoke" />
      {legacy && <input type="hidden" name="organizationId" value={id} />}
      <input type="hidden" name="invitationId" value={item.id} />
      <button className="button button-secondary" type="submit" data-confirm="Revoke this invitation? The person will no longer be able to accept it.">Revoke invitation</button>
    </ActionForm>}
    {!legacy && item.canReplace && <ActionForm action={`${workspacePath(id)}/invitations/action`} method="post" className="context-form" pendingLabel="Creating invitation…">
      <input type="hidden" name="intent" value="replace" /><input type="hidden" name="invitationId" value={item.id} />
      <input type="hidden" name="personId" value={item.personId} /><input type="hidden" name="role" value={item.role} />
      <label><input type="checkbox" name="confirmReplacement" value="yes" required /> Create a new seven-day invitation for this person and role.</label>
      <button className="button button-secondary" type="submit">Create replacement invitation</button>
    </ActionForm>}
  </li>;
}

/** OWN-005: apps leaving this organization or offered to it. Shown to owners
 * and administrators only when a move is open, or when the list can't be checked. */
function OrganizationMovesCard({ id, moves, noticeKey }: { id: string; moves: OrganizationMoves | null; noticeKey?: string }) {
  const page = workspacePath(id);
  if (!page || (moves && moves.leaving.length + moves.arriving.length === 0 && !noticeKey)) return null;
  return <section id="move"><SurfaceCard title="Apps moving">
    <MoveNotice noticeKey={noticeKey} />
    {!moves ? <AvailabilityPanel title="App moves could not be checked" description="Refresh to see whether an app is leaving or offered to this organization." action={<RetryButton />} /> : <>
      {moves.leaving.length > 0 && <><h3>Leaving this organization</h3>
        <p>Any owner can cancel until the waiting time ends. Nothing has changed yet.</p>
        <ul className="context-list">{moves.leaving.map(move => <li key={move.id}><MoveDetails move={move} returnTo={page} recentSignIn={moves.recentSignIn} /></li>)}</ul></>}
      {moves.arriving.length > 0 && <><h3>Offered to this organization</h3>
        <p>Accepting makes this organization the owner after the waiting time. Its owners and administrators then manage the app.</p>
        <ul className="context-list">{moves.arriving.map(move => <li key={move.id}><MoveDetails move={move} returnTo={page} recentSignIn={moves.recentSignIn} /></li>)}</ul></>}
    </>}
  </SurfaceCard></section>;
}

/** OWN-002: apps people asked this organization to take. Shown to owners
 * and administrators only when something waits, or when the list can't be checked. */
function IncomingTransfers({ id, name, transfers }: { id: string; name: string; transfers: ApplicationTransfer[] | null }) {
  if (transfers?.length === 0) return null;
  return <section id="app-transfers"><SurfaceCard title="Apps waiting for your decision">
    {!transfers ? <AvailabilityPanel title="App requests could not be checked" description="Refresh to see whether anyone asked this organization to take an app." action={<RetryButton />} /> : <>
      <p>Accepting makes {name} the owner. Its owners and administrators then manage the app, and the person who asked keeps access only through their role here.</p>
      <ul className="context-list">{transfers.map(item => <li key={item.id}>
        <div><strong>{item.applicationName}</strong> · <code>{item.clientId}</code><br />Asked by <MemberName organizationId={id} id={item.fromPersonId} /></div>
        <p>Asked <LocalTime value={item.createdAt} /> · Ends <LocalTime value={item.expiresAt} /></p>
        <ActionForm className="context-actions" action={`${workspacePath(id)}/transfers/action`} method="post" pendingLabel="Recording decision…">
          <input type="hidden" name="transferId" value={item.id} />
          <button className="button button-primary" name="decision" value="accept" type="submit"
            data-confirm={`Take ${item.applicationName} into ${name}? Its owners and administrators will manage it.`}>Accept</button>
          <button className="button button-secondary" name="decision" value="decline" type="submit"
            data-confirm={`Decline ${item.applicationName}? It stays with the person who asked.`}>Decline</button>
        </ActionForm>
      </li>)}</ul>
    </>}
  </SurfaceCard></section>;
}

/** NOTE-001: requests to decide, access lent to you, guests ending, guests without a sponsor, and your own end date. */
function Notices({ org, path, notices, owner }: { org: string; path: string; notices: NoticesLoad; owner: boolean }) {
  if (notices.state === 'signed-out') return null;
  if (notices.state !== 'ready') return <AvailabilityPanel title="What needs your attention could not be checked" description="Other parts of this page still work. Refresh to try again." action={<RetryButton />} />;
  const data = notices.data;
  if (!noticeCount(data)) return null;
  const who = (item: { kind: 'guest' | 'supplier'; supplierName?: string }) => item.kind === 'supplier' ? `supplier from ${item.supplierName}` : 'guest';
  const { managers } = data, needed = managers && managers.missing > 0 && (managers.missing === 1 ? 'One more administrator' : `${managers.missing} more administrators`);
  const invite = <a className="button button-secondary button-compact" href={`${path}#invite`}>Invite people</a>;
  return <section id="notices"><SurfaceCard title="Needs your attention">
    <ul className="context-list">
      {data.myParticipation && <li><div>You are a {who(data.myParticipation)} here until <LocalTime value={data.myParticipation.endsAt} />. Your sponsor can extend it.</div></li>}
      {(data.secondOwner || needed) && <li>
        <div>This organization needs more people who can run it. Still missing:
          <ul>{[
            data.secondOwner && { by: data.secondOwner.dueAt, text: <li key="owner"><strong>{data.secondOwner.owners ? 'A second owner' : 'Two owners who can sign in'}</strong> by <LocalTime value={data.secondOwner.dueAt} dateOnly />.
              {' '}<strong>If not, it is frozen that day</strong>: nobody can work for it or change anything here until there {data.secondOwner.owners ? 'is a second owner' : 'are two'}.</li> },
            managers && needed && { by: managers.dueAt ?? '', text: <li key="managers"><strong>{needed}</strong>{managers.appsPaused ? '. Until then it cannot add apps. Everything else keeps working.'
              : <>{managers.dueAt && <> by <LocalTime value={managers.dueAt} dateOnly /></>}. If not, it cannot add apps until it has enough.</>}
              {data.secondOwner && ' A new owner counts as one of them, unless they are an administrator already.'}</li> },
          ].filter(item => !!item).sort((a, b) => Date.parse(a.by || '9999-12-31') - Date.parse(b.by || '9999-12-31')).map(item => item.text)}</ul>
          <p>{owner ? <>Change a member’s role below, or invite someone. They join first; then you can give them another role.
            {data.secondOwner && ' As owner, choose a cofounder or someone else you trust, not another account of your own.'}</> : 'Only an owner can choose them, so tell an owner.'}</p>
          {owner && data.secondOwner && <p>{whySecondOwner} {notLegalOwner}</p>}</div>
        {owner && invite}
      </li>}
      {data.leavingSoon.map(item => <li key={`leaving-${item.personId}`}>
        <div><MemberName organizationId={org} id={item.personId} />, an administrator, is leaving and can go from <LocalTime value={item.leavesFrom} dateOnly />.</div>
      </li>)}
      {data.waitingRequests.map(item => <li key={`request-${item.installationId}`}>
        <div><strong>{item.applicationName}</strong>: {item.waiting} access {item.waiting === 1 ? 'request is' : 'requests are'} waiting, the first since <LocalTime value={item.oldestAt} />.</div>
        <Link className="button button-secondary button-compact" href={`${path}/apps/${item.installationId}#requests`}>Decide</Link>
      </li>)}
      {data.lentToMe.map(item => <li key={`lent-${item.id}`}>
        <div><MemberName organizationId={org} id={item.lenderPersonId} /> lent you <strong>{capabilityLabels[item.capability]}</strong> in {item.applicationName}, from <LocalTime value={item.startsAt} /> until <LocalTime value={item.endsAt} />.</div>
      </li>)}
      {data.sponsoredEndingSoon.map(item => <li key={`ending-${item.personId}`}>
        <div><MemberName organizationId={org} id={item.personId} />, a {who(item)} you sponsor, stops having access on <LocalTime value={item.endsAt} />.</div>
        <Link className="button button-secondary button-compact" href={`${path}/apps/people?person=${item.personId}#guests`}>Extend or end</Link>
      </li>)}
      {data.withoutSponsor.map(item => <li key={`sponsor-${item.personId}`}>
        <div><MemberName organizationId={org} id={item.personId} />, a {who(item)}, has no sponsor here any more. Their access still ends on <LocalTime value={item.endsAt} />.</div>
        <Link className="button button-secondary button-compact" href={`${path}/apps/people?person=${item.personId}#guests`}>Choose a sponsor</Link>
      </li>)}
    </ul>
  </SurfaceCard></section>;
}

/** The second way to invite stays one press away until something in it waits. */
function Fold({ when, title, count, children }: { when: boolean; title: string; count: number; children: ReactNode }) {
  return when ? <details className="information-details fold" open={count > 0}><summary>{title}</summary>{children}</details> : <>{children}</>;
}

export default async function OrganizationPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = workspacePath(id)!;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const overview = await loadOrganizationOverview(id, identity.person.id, identityApi), query = parseWorkspaceQuery(await searchParams);
  if (overview.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  // ORG-003: a suspended organization answers "not found" everywhere but here, where its members read what happened.
  const standing = overview.state === 'not-found' ? await loadSuspendedStanding(id, identityApi) : null;
  if (standing) {
    const problem = parseWorkspaceQuery(await searchParams)?.error;
    const { role: standingRole, frozen } = standing, saved = contextNotice(query?.notice);
    // OWN-006: a frozen organization can still invite people, so that one of them can become the second owner.
    const email = frozen && standingRole !== 'member' ? await loadEmailInvitations(id, { status: 'pending' }, identityApi) : null;
    return <AppShell active="contexts" returnTo={path} title={standing.name} description={`Your role here: ${standing.role}.`} personStatus={identity.person.status}>
      {contextError(problem) && <p className="context-alert" role="alert">{contextError(problem)}</p>}
      {frozen && saved && <p className="context-alert context-success" role="status">{saved}</p>}
      {frozen ? <><OwnerRequestAlert person={identity.person} organizationId={id} />
        <OrganizationFrozen standing={standing} frozen={frozen} personId={identity.person.id} invite={standingRole !== 'member' && <>
          <EmailInvitationsCard organizationId={id} organizationName={standing.name} owner={standingRole === 'owner'} oneAtATime
            data={email?.state === 'ready' ? email.data : null} query={null} origin={origin()} />
          <SurfaceCard title="Invite by AccessLobby ID"><CreateInvitation id={id} name={standing.name} role={standingRole} legacy /></SurfaceCard></>} /></>
        : <OrganizationSuspended standing={standing} personId={identity.person.id} legal={await getLegalLinks()} />}
      <Link className="text-link" href="/contexts">Personal & organizations</Link>
    </AppShell>;
  }
  if (overview.state !== 'ready') return <AppShell active="contexts" title="Organization" description="Manage members and invitations.">
    {overview.state === 'not-found' || overview.state === 'forbidden'
      ? <AvailabilityPanel title="You cannot open this organization" description="You are not a member of it now, or it no longer exists. If you still need access, ask one of its owners for an invitation." />
      : <AvailabilityPanel title="Organization could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />}
    <Link className="text-link" href="/contexts">Personal & organizations</Link>
  </AppShell>;
  const role = overview.data.viewerRole, manager = role !== 'member';
  const memberQuery = query?.section === 'members' ? query.members : {},
    invitationQuery: InvitationFilters = query?.section === 'invitations' ? query.invitations : { status: 'pending' };
  const listsMembers = query?.section === 'overview' || query?.section === 'members',
    listsInvitations = manager && (query?.section === 'overview' || query?.section === 'invitations'),
    listsEmail = manager && (query?.section === 'overview' || query?.section === 'email-invitations');
  const [memberResult, invitationResult, emailResult, transferResult, jobResult, participantResult, noticeResult, mergeResult, moveResult] = await Promise.all([
    listsMembers ? loadOrganizationMembers(id, identity.person.id, memberQuery, identityApi) : null,
    listsInvitations ? loadOrganizationInvitations(id, identity.person.id, invitationQuery, identityApi) : null,
    listsEmail ? loadEmailInvitations(id, query?.emailInvitations ?? { status: 'pending' }, identityApi) : null,
    // Only owners and administrators decide; the read is skipped for members.
    manager ? identityApi(`/v1/organizations/${id}/application-transfers`).catch((error: unknown) => error) : null,
    // JOB-001 and GUEST-001 on each member row, for owners and administrators.
    listsMembers && manager ? loadMemberJobs(id, identityApi) : null,
    listsMembers && manager ? loadParticipants(id, identityApi) : null,
    // NOTE-001: what needs this person's attention here.
    query?.section === 'settings' ? null : loadOrganizationNotices(id, identityApi),
    // MRG-001: only owners may stop it, so only they ask.
    role === 'owner' && query?.section !== 'settings' ? loadOrganizationMerges(id, identityApi) : [],
    // OWN-005: apps leaving or offered; owners and administrators only.
    manager && query?.section !== 'settings' ? identityApi(`/v1/organizations/${id}/application-moves`).catch((error: unknown) => error) : null,
  ]);
  const jobOf = new Map(jobResult?.state === 'ready' ? jobResult.data.jobs.map(item => [item.personId, item.job]) : []);
  const stayOf = new Map(participantResult?.state === 'ready' ? participantResult.data.filter(item => !item.ended).map(item => [item.personId, item]) : []);
  const rowsKnown = jobResult?.state === 'ready' && participantResult?.state === 'ready';
  if (transferResult instanceof Error && transferResult.message === 'signed_out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (transferResult instanceof Response && transferResult.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (moveResult instanceof Response && moveResult.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  let moves: OrganizationMoves | null = null;
  if (moveResult instanceof Response && moveResult.ok) {
    try { moves = parseOrganizationMoves(await moveResult.json(), id); } catch { /* Show the retry state. */ }
  }
  let transfers: ApplicationTransfer[] | null = null;
  if (transferResult instanceof Response && transferResult.ok) {
    try { transfers = parseIncomingTransfers(await transferResult.json(), id); } catch { /* Show the retry state. */ }
  }
  if (memberResult?.state === 'signed-out' || invitationResult?.state === 'signed-out' || emailResult?.state === 'signed-out') {
    return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  }
  const members = memberResult?.state === 'ready' && memberResult.data.viewerRole === role ? memberResult.data : null,
    invitations = invitationResult?.state === 'ready' && invitationResult.data.viewerRole === role ? invitationResult.data : null;
  const error = query?.error === 'replacement_unavailable' ? 'This invitation changed or cannot be replaced. Check its current status before creating another.' : contextError(query?.error);
  const notice = contextNotice(query?.notice), legacy = query?.section === 'overview';
  const settings = query?.section === 'settings';
  const transferKey = query?.transfer;
  const transferNotice = typeof transferKey === 'string' && Object.hasOwn(applicationTransferNotices, transferKey) ? applicationTransferNotices[transferKey] : null;
  const mergeKey = query?.accountMerge, mergeNotice = mergeKey && Object.hasOwn(organizationMergeNotices, mergeKey) ? organizationMergeNotices[mergeKey]! : null;
  const transferSuccess = ['accepted', 'declined'].includes(transferKey ?? '');
  return <AppShell active="contexts" returnTo={path} title={overview.data.organization.name} description={`Your role here: ${role}.`}
    personStatus={identity.person.status} actions={manager && query?.section === 'overview' ? <a className="button button-primary button-compact" href="#invite">Invite people</a> : undefined}>
    {error && <p className="context-alert" role="alert">{error}</p>}
    {notice && <p className="context-alert context-success" role="status">{notice}</p>}
    {transferNotice && <p className={`context-alert${transferSuccess ? ' context-success' : ''}`} role={transferSuccess ? 'status' : 'alert'}>{transferNotice}</p>}
    {mergeNotice && <p className={`context-alert${mergeNotice.role === 'status' ? ' context-success' : ''}`} role={mergeNotice.role}>{mergeNotice.text}</p>}
    <OwnerRequestAlert person={identity.person} organizationId={id} />
    <OrganizationTabs id={id} active={settings ? 'settings' : 'people'} />
    {noticeResult && <Notices org={id} path={path} notices={noticeResult} owner={role === 'owner'} />}
    <OrganizationAccountMerges id={id} viewerId={identity.person.id} merges={mergeResult} />
    {!settings && !overview.data.ownName && <OwnNameCard id={id} ownName={null} suggested={await currentPersonName()} />}
    {manager && <IncomingTransfers id={id} name={overview.data.organization.name} transfers={transfers} />}
    {manager && !settings && <OrganizationMovesCard id={id} moves={moves} noticeKey={query?.move} />}
    {!query ? <AvailabilityPanel title="These filters are not valid" description="Reset the view and choose supported filters." action={<Link className="text-link" href={path}>Reset organization view</Link>} /> :
      <section className="context-grid">
        {listsMembers && <SurfaceCard title="Members">
          {legacy ? <details className="information-details fold"><summary>Find a member</summary><MemberFiltersForm id={id} value={memberQuery} /></details> : <MemberFiltersForm id={id} value={memberQuery} />}
          {!members ? <AvailabilityPanel title="Members could not be checked" description="Refresh before managing membership." action={<RetryButton />} /> : <>
            {members.members.length === 0 ? <p>No members match these filters.</p> : <ul className="context-list">{members.members.map(member => <li key={member.personId}>
              <div><MemberLabel id={member.personId} name={member.name} /><br /><strong>{member.role}</strong>{member.personId === identity.person.id ? ' · You' : ''}
                {jobOf.get(member.personId) && <> · {jobOf.get(member.personId)}</>}
                {stayOf.get(member.personId) && <><br />{stayOf.get(member.personId)!.kind === 'supplier' ? `Supplier from ${stayOf.get(member.personId)!.supplierName}` : 'Guest'} until{' '}
                  <LocalTime value={stayOf.get(member.personId)!.endsAt} /></>}</div>
              {(manager && rowsKnown || role === 'owner') && <details className="information-details fold">
                <summary aria-label={`Change job or role: ${memberLabel(member.personId, member.name)}`}>Change job or role</summary>
                {manager && rowsKnown && <ActionForm className="inline-form" action={`${path}/apps/people/action`} method="post" pendingLabel="Saving job…">
                  <input type="hidden" name="intent" value="job" /><input type="hidden" name="personId" value={member.personId} />
                  <input type="hidden" name="seenAt" value={jobResult.data.asOf} />
                  <label>Job <input name="job" maxLength={60} defaultValue={jobOf.get(member.personId) ?? ''} aria-label={`Job for ${memberLabel(member.personId, member.name)}`} /></label>
                  <button className="button button-secondary button-compact" type="submit">Save job</button>
                  <Link className="button button-secondary button-compact" href={`${path}/apps/people?person=${member.personId}#guests`}>{stayOf.has(member.personId) ? 'Change end date' : 'Set an end date'}</Link>
                </ActionForm>}
              {role === 'owner' && <ActionForm className="context-actions" action="/contexts/action" method="post">
                <input type="hidden" name="intent" value="role" /><input type="hidden" name="organizationId" value={id} /><input type="hidden" name="personId" value={member.personId} />
                <input type="hidden" name="expectedRole" value={member.role} />
                <label>Change organization role <select name="role" defaultValue={member.role} aria-label={`Role for ${memberLabel(member.personId, member.name)}`}>
                  <option value="owner">Owner</option><option value="administrator">Administrator</option><option value="member">Member</option>
                </select></label>
                <button className="button button-secondary" type="submit" data-confirm={`Change the role of ${member.name ?? 'this person'} in ${overview.data.organization.name}? Owners can manage membership and assign roles, and are accountable for the organization’s account. Being an owner here does not make anyone a legal owner.`}>Save role</button>
              </ActionForm>}
              </details>}
              {member.personId === identity.person.id ? <Link className="button button-secondary" href={memberChangeHref(id, { change: 'remove', people: [member.personId] })}>Leave organization</Link> :
                (role === 'owner' || role === 'administrator' && member.role === 'member') && <div className="context-actions">
                  <Link className="button button-secondary" href={memberChangeHref(id, { change: 'remove', people: [member.personId] })} aria-label={`Remove member ${memberLabel(member.personId, member.name)}`}>Remove member</Link>
                  <label className="member-choice"><input type="checkbox" name="person" value={member.personId} form="member-selection" aria-label={`Select ${memberLabel(member.personId, member.name)}`} /> Select</label>
                </div>}
            </li>)}</ul>}
            {manager && members.members.some(member => member.personId !== identity.person.id && (role === 'owner' || member.role === 'member')) &&
              <details className="information-details fold"><summary>Change several members at once</summary><form id="member-selection" method="get" action={`${path}/members/change`} className="context-form" aria-label="Change selected members">
                <label htmlFor="member-selection-change">Tick members above, then choose</label>
                <select id="member-selection-change" name="change" defaultValue="remove">
                  <option value="remove">{memberChangeLabels.remove}</option>
                  {role === 'owner' && (['member', 'administrator', 'owner'] as const).map(value => <option key={value} value={value}>{memberChangeLabels[value]}</option>)}
                </select>
                <button className="button button-secondary" type="submit">Check what will change</button>
              </form></details>}
            <p>Showing {members.members.length} {members.members.length === 1 ? 'member' : 'members'} on this page.
              {!manager && overview.data.memberListVisibleTo === 'managers' && ' This organization shows its full list only to owners and administrators.'}</p>
            {manager && <p><Link className="text-link" href={departuresPath(id)}>People who left</Link></p>}
            {members.nextCursor && <Link className="text-link" href={workspaceHref(id, 'members', { ...memberQuery, after: members.nextCursor })!}>Next members</Link>}
          </>}
        </SurfaceCard>}
        {(query.section === 'invitations' || query.section === 'email-invitations') && !manager && <AvailabilityPanel title="Invitation management is unavailable" description="Only organization owners and administrators can manage invitations." />}
        {listsEmail && <section id="invite" className="stacked"><EmailInvitationsCard organizationId={id} organizationName={overview.data.organization.name} owner={role === 'owner'}
          data={emailResult?.state === 'ready' && emailResult.data.viewerRole === role ? emailResult.data : null}
          query={query.emailInvitations ?? null} origin={origin()} />
          {legacy && <p className="context-actions"><Link className="text-link" href={workspaceHref(id, 'invitations')!}>Invitation history</Link></p>}
        </section>}
        {listsInvitations && <Fold when={legacy} title="Invite with an AccessLobby ID" count={invitations?.invitations.length ?? 0}><SurfaceCard title="Invite with an AccessLobby ID">
          {!invitations ? <AvailabilityPanel title="Invitations could not be checked" description="Refresh before creating or changing an invitation." action={<RetryButton />} /> : <>
            <CreateInvitation id={id} name={overview.data.organization.name} role={role} legacy={legacy} />
            <h3>{legacy ? 'Pending invitations' : 'Invitation history'}</h3>
            {!legacy && <InvitationFiltersForm id={id} value={invitationQuery} />}
            {invitations.invitations.length === 0 ? <p>{legacy ? 'None pending.' : 'No invitations match these filters.'}</p> :
              <ul className="context-list">{invitations.invitations.map(item => <InvitationRow key={item.id} id={id} item={item} legacy={legacy} />)}</ul>}
            <p>Showing {invitations.invitations.length} invitations on this page.</p>
            {invitations.nextCursor && <Link className="text-link" href={workspaceHref(id, 'invitations', { ...invitationQuery, after: invitations.nextCursor })!}>Next invitations</Link>}
            {!legacy && <p>Checked <LocalTime value={invitations.asOf} />. Refresh to check for later changes.</p>}
          </>}
        </SurfaceCard></Fold>}
      </section>}
    {settings && <section className="context-grid">
      <SurfaceCard title="Names and lists">
        {overview.data.ownName ? <OwnNameCard id={id} ownName={overview.data.ownName} suggested={null} /> : <p><Link className="text-link" href={path}>Show your name to your team →</Link></p>}
        {role === 'owner' && <MemberListVisibilityForm id={id} visibleTo={overview.data.memberListVisibleTo} />}
        {manager && <ArrowLink href={`${path}/listing`}>Public listing</ArrowLink>}
        {overview.data.staffImport && <ArrowLink href={`${path}/staff-import`}>Staff import</ArrowLink>}
        {manager && billingEnabled() && <ArrowLink href={billingPath(id)}>Plan and invoices</ArrowLink>}
        {manager && outsideAppsEnabled() && <ArrowLink href={workAppsPath(id)}>Outside apps we use</ArrowLink>}
        {manager && outsideAppsEnabled() && <ArrowLink href={companyPath(id)}>Apps for people outside</ArrowLink>}
      </SurfaceCard>
      <OrganizationProfileCard id={id} profile={overview.data.profile} owner={role === 'owner'} />
      {manager && <OrganizationContactsCard id={id} contacts={overview.data.contacts} />}
    </section>}
    {settings && <details className="information-details"><summary>Membership and ownership rules</summary>
      <p>Only owners can assign owner or administrator roles. The last owner must appoint another before leaving. From three people on, an organization needs an owner and at least two administrators; more owners count too. Nobody can leave or step down if that would break this. If somebody is removed, there are 14 days to name another. After the time runs out the organization cannot add apps, but nobody loses access. App access and billing stay separate.</p>
      {role === 'administrator' && <p>No owner can be reached any more? <Link className="text-link inline-text-link" href={ownerRequestPath(id)}>Ask to become an owner</Link>. It takes at least a month.</p>}
      <p>Organization ID: <code>{id}</code>. Lists show up to 25 records at a time; a page is not the complete owner count.</p>
      <p>A replacement invitation is a new invitation for the same person and role. It does not restore an old link or send email.</p>
    </details>}
  </AppShell>;
}
