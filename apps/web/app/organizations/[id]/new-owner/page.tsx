import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { LocalTime } from '@/components/local-time';
import { MemberName } from '@/components/member-name';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { loadOrganizationOverview, workspacePath, workspaceUuid } from '@/lib/organization-workspace';
import { loadOwnerRequest, ownerConfirmHref, ownerContactLabels, ownerRequestIsOpen, ownerRequestNotices, ownerRequestPath,
  type OwnerContactKind, type OwnerRequest, type OwnerRequestState } from '@/lib/owner-requests';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Ask to become an owner', robots: { index: false, follow: false } };

const results: Partial<Record<OwnerRequest['status'], string>> = {
  completed: 'Completed. The person who asked became an owner.', undone: 'Undone by an earlier owner.', withdrawn: 'Withdrawn by the person who asked.',
  objected: 'Stopped by another administrator.', owner_active: 'Ended, because an owner signed in.', code_refused: 'Ended, because the code was wrong too many times.',
  declined: 'Declined by an operator.', expired: 'Ran out of time.',
};
const proofName = (proof: OwnerRequest['proof']) => proof.kind === 'website' ? proof.target : `the ${ownerContactLabels[proof.target as OwnerContactKind]}`;

function Button({ id, request, intent, label, pending, confirm, danger, children }: { id: string; request: OwnerRequest; intent: string; label: string; pending: string;
  confirm?: string; danger?: boolean; children?: ReactNode }) {
  return <ActionForm action={`${ownerRequestPath(id)}/action`} method="post" className="context-form" pendingLabel={pending} confirmMessage={confirm}>
    <input type="hidden" name="intent" value={intent} /><input type="hidden" name="requestId" value={request.id} />
    {children}
    <button className={`button ${danger ? 'button-danger' : intent === 'withdraw' ? 'button-secondary' : 'button-primary'}`} type="submit">{label}</button>
  </ActionForm>;
}

/** What happens now, in the words of the person who asked. */
function Progress({ id, request, waitDays }: { id: string; request: OwnerRequest; waitDays: number }) {
  if (request.status === 'proven') return <p>Your proof is accepted. Next, an AccessLobby operator writes to the owner. Then the owner has {waitDays} days to answer.</p>;
  if (request.status === 'waiting') return <p>The owner has until <LocalTime value={request.waitEndsAt!} /> to answer. After that, operators decide. You have nothing to do now.</p>;
  if (request.dns) return <>
    <p>At the company that manages the web address {request.proof.target}, add a DNS record of the type <strong>TXT</strong> with this name and value. Then check it here.</p>
    <div className="context-form"><CopyIdentifier label="Name" value={request.dns.host} copyLabel="Copy name" description="Some providers add your web address to the name by themselves." />
    <CopyIdentifier label="Value" value={request.dns.value} copyLabel="Copy value" description="You can delete the record again once the proof is accepted." /></div>
    <Button id={id} request={request} intent="check_website" label="Check the record" pending="Checking…" />
  </>;
  return <>
    <p>{request.codeSentAt ? <>We sent a code by email to {proofName(request.proof)} on <LocalTime value={request.codeSentAt} />. Ask that person for it.</>
      : <>An AccessLobby operator will send a code by email to {proofName(request.proof)}. Ask that person for it, then enter it here.</>}</p>
    <Button id={id} request={request} intent="enter_code" label="Check the code" pending="Checking…">
      <label htmlFor="owner-code">Code from the email</label>
      <input id="owner-code" name="code" required maxLength={40} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-describedby="owner-code-hint" />
      <small id="owner-code-hint">{request.attemptsLeft === 1 ? 'You have 1 try left.' : `You have ${request.attemptsLeft} tries left.`}</small>
    </Button>
  </>;
}

function Open({ id, request, data }: { id: string; request: OwnerRequest; data: OwnerRequestState }) {
  return <SurfaceCard title={request.askedByYou ? 'Your request' : 'Someone asks to become an owner'}>
    {request.askedByYou ? <Progress id={id} request={request} waitDays={data.policy.waitDays} /> : <>
      <p><MemberName organizationId={id} id={request.askedBy} /> says that the owners cannot be reached, and wants to become an owner. If an owner can be reached, or if this is wrong, stop it now.</p>
      {request.actions.includes('object') && <Button id={id} request={request} intent="object" label="Stop this request" pending="Stopping…" danger
        confirm="Stop this request? The owners stay as they are." />}
    </>}
    <dl><DataRow label="Asked"><LocalTime value={request.requestedAt} /></DataRow>
      <DataRow label="Proof">{request.provenAt ? 'Accepted' : 'Not given yet'}, through {proofName(request.proof)}</DataRow>
      {request.notifiedAt && <DataRow label="Owner written to"><LocalTime value={request.notifiedAt} /></DataRow>}
      {request.waitEndsAt && <DataRow label="Earliest decision"><LocalTime value={request.waitEndsAt} /></DataRow>}
      <DataRow label="Ends if unfinished"><LocalTime value={request.expiresAt} /></DataRow></dl>
    {request.actions.includes('withdraw') && <Button id={id} request={request} intent="withdraw" label="Withdraw my request" pending="Withdrawing…" confirm="Withdraw your request? You would have to start again." />}
  </SurfaceCard>;
}

function Ask({ id, data }: { id: string; data: OwnerRequestState }) {
  const { policy, proofs } = data;
  if (data.viewerRole === 'owner') return <SurfaceCard title="You are an owner"><p>Nobody is asking to become an owner now. You can make a second person owner yourself, on the People page. Then the organization is never stuck.</p></SurfaceCard>;
  if (data.canAskFrom && Date.parse(data.canAskFrom) > Date.now()) return <SurfaceCard title="You cannot ask yet">
    <p>You can ask from <LocalTime value={data.canAskFrom} />, when you have been an administrator here for {policy.administratorDays} days.</p></SurfaceCard>;
  if (!proofs) return null;
  if (!proofs.websites.length && !proofs.contacts.length) return <SurfaceCard title="There is no proof you can use">
    <p>This organization has no app address that was proven at least {policy.proofDays} days ago, and no contact that somebody else entered at least {policy.proofDays} days ago. AccessLobby support can look at it with you.</p>
    <Link className="text-link" href="/help#support">Contact support</Link></SurfaceCard>;
  if (!data.twoStepConfirmed) return <SurfaceCard title="Confirm that it is you">
    <p>Confirm with your second sign-in step first. If you have none yet, we help you to set it up.</p>
    {/* Document navigation: an OIDC start is never prefetched by the client router. */}
    <a className="button button-primary" href={ownerConfirmHref(id)}>Confirm it is you</a></SurfaceCard>;
  return <SurfaceCard title="Ask to become an owner">
    <ActionForm action={`${ownerRequestPath(id)}/action`} method="post" className="context-form" pendingLabel="Sending…"
      confirmMessage="Send this request? The owners and the other administrators will see it.">
      <input type="hidden" name="intent" value="ask" />
      <fieldset className="choice-group"><legend>How will you prove that you act for this organization?</legend>
        {proofs.websites.map(item => <label key={item.applicationId}><input type="radio" name="proof" value={`website:${item.applicationId}`} required /> Change the DNS records of {item.host} ({item.name})</label>)}
        {proofs.contacts.map(kind => <label key={kind}><input type="radio" name="proof" value={`contact:${kind}`} required /> Get a code that we email to your {ownerContactLabels[kind]}</label>)}
      </fieldset>
      <button className="button button-primary" type="submit">Send request</button>
    </ActionForm>
  </SurfaceCard>;
}

export default async function NewOwnerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = ownerRequestPath(id), organization = workspacePath(id)!;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const [overview, loaded, query] = await Promise.all([loadOrganizationOverview(id, identity.person.id, identityApi), loadOwnerRequest(id, identityApi), searchParams]);
  if (overview.state === 'signed-out' || loaded.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  const name = overview.state === 'ready' ? overview.data.organization.name : null;
  // An owner, or an administrator who did not ask, reviews a request instead.
  const asks = loaded.state !== 'ready' || loaded.data.viewerRole === 'administrator' && (!loaded.data.request || loaded.data.request.askedByYou || !ownerRequestIsOpen(loaded.data.request));
  const frame = (children: ReactNode) => <AppShell active="contexts" returnTo={path} title={asks ? 'Ask to become an owner' : 'New owner request'}
    description={asks ? `For an administrator${name ? ` of ${name}` : ''}, when no owner can be reached any more.` : `About the owners${name ? ` of ${name}` : ''}.`} personStatus={identity.person.status}
    actions={<Link className="button button-secondary button-compact" href={organization}>Back to the organization</Link>}>{children}</AppShell>;
  if (loaded.state === 'not-allowed') return frame(<AvailabilityPanel title="Only owners and administrators can use this page" description="If the owners are gone, ask an administrator of the organization. While AccessLobby has suspended an organization, nobody can use this page." />);
  if (loaded.state !== 'ready') return frame(<AvailabilityPanel title="The request could not be checked" description="We do not know right now whether a request is open. Try again." action={<RetryButton />} />);
  const data = loaded.data, { request, policy } = data, open = request && ownerRequestIsOpen(request) ? request : null;
  const notice = typeof query.notice === 'string' && Object.hasOwn(ownerRequestNotices, query.notice) ? ownerRequestNotices[query.notice] : null;
  const undo = request?.actions.includes('undo') ? request : null;
  return frame(<>
    {notice && <p className={`context-alert${notice.role === 'status' ? ' context-success' : ''}`} role={notice.role}>{notice.text}</p>}
    <section className="context-grid">
      {undo ? <SurfaceCard title="There is a new owner">
        <p><MemberName organizationId={id} id={undo.askedBy} /> became an owner on <LocalTime value={undo.completedAt!} />, because you could not be reached. You are still an owner. Until <LocalTime value={undo.undoUntil!} /> nobody can change your role, and you can undo this.</p>
        <Button id={id} request={undo} intent="undo" label="Undo this" pending="Undoing…" danger confirm="Undo this? That person becomes an administrator again. Invitations they sent as an owner are withdrawn." />
      </SurfaceCard> : open ? <Open id={id} request={open} data={data} /> : <Ask id={id} data={data} />}
      {request && !open && !undo && <SurfaceCard title="Last request"><dl>
        <DataRow label="Asked by"><MemberName organizationId={id} id={request.askedBy} /></DataRow>
        <DataRow label="Asked"><LocalTime value={request.requestedAt} /></DataRow>
        <DataRow label="Result">{results[request.status]}</DataRow>
        {request.status === 'completed' && <DataRow label="Earlier owners can undo it until"><LocalTime value={request.undoUntil!} /></DataRow>}</dl></SurfaceCard>}
      <SurfaceCard title="How it works">
        <ol className="recovery-steps">
          <li>An administrator asks, and proves that they act for the organization: a DNS record on its web address, or a code sent to one of its contacts.</li>
          <li>We write to the owner, and the other administrators see the request here. The owner has {policy.waitDays} days.</li>
          <li>If an owner signs in, or another administrator says no, the request ends.</li>
          <li>Otherwise {policy.approvals} different AccessLobby operators must each approve.</li>
          <li>The administrator becomes an owner. The earlier owner stays an owner too, and can undo it for {policy.undoDays} days.</li>
        </ol>
        <p>Papers, names and stories do not count as proof. We never give an organization to someone who is not already its administrator.</p>
      </SurfaceCard>
    </section>
  </>);
}
