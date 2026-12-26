import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { StaffImportKey } from '@/components/staff-import-key';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { emailInvitationsHref } from '@/lib/email-invitations';
import { loadOrganizationOverview, workspacePath, workspaceUuid } from '@/lib/organization-workspace';
import { canInviteAgain, loadStaffImport, staffImportErrors, staffImportHref, staffImportNotices, staffImportPath, staffImportQuery, staffStateText,
  type StaffImport, type StaffImportQuery, type StaffKey, type StaffPerson } from '@/lib/staff-import';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Staff import', robots: { index: false, follow: false } };

function Key({ org, action, item }: { org: string; action: string; item: StaffKey }) {
  return <li>
    <div><strong>Created <LocalTime value={item.createdAt} /></strong><br />
      {item.lastUsedAt ? <>Last used <LocalTime value={item.lastUsedAt} /></> : 'Never used'}</div>
    <p>Works until <LocalTime value={item.expiresAt} />. Created by <MemberName organizationId={org} id={item.createdBy} /></p>
    {!item.canInvite && <p className="context-alert">The person who created this key can no longer invite people here. It can still stop people, but it cannot add anyone. Create a new key and end this one.</p>}
    <ActionForm action={action} method="post" pendingLabel="Ending…">
      <input type="hidden" name="intent" value="end-key" /><input type="hidden" name="keyId" value={item.id} />
      <button className="button button-secondary" type="submit"
        data-confirm="End this key? Your directory can no longer add or stop people with it. People who already joined stay members.">End key</button>
    </ActionForm>
  </li>;
}

function Person({ org, action, name, item }: { org: string; action: string; name: string; item: StaffPerson }) {
  const state = staffStateText[item.state];
  return <li>
    <div><strong>{item.email}</strong><br /><StatusBadge tone={state.tone}>{state.label}</StatusBadge></div>
    <p>Updated <LocalTime value={item.updatedAt} />{item.memberPersonId && <> · <MemberName organizationId={org} id={item.memberPersonId} /></>}</p>
    {canInviteAgain(item.state) && <ActionForm action={action} method="post" pendingLabel="Inviting…">
      <input type="hidden" name="intent" value="invite" /><input type="hidden" name="staffId" value={item.id} />
      <button className="button button-secondary" type="submit" aria-label={`Invite again: ${item.email}`}
        data-confirm={item.state === 'declined' ? `${item.email} said no to joining ${name}. Invite them again?` : undefined}>Invite again</button>
    </ActionForm>}
  </li>;
}

function People({ id, name, data, query }: { id: string; name: string; data: StaffImport; query: StaffImportQuery }) {
  const total = Object.values(data.counts).reduce((sum, value) => sum + value, 0), current = total - data.counts.stopped;
  return <SurfaceCard title="People from your directory">
    {total === 0 ? <p>{data.keys.length ? 'Your directory has not sent anyone yet.' : 'Nobody yet. Connect your directory first.'}</p> : <>
      <p><strong>{data.counts.member}</strong> of {current} current {current === 1 ? 'person has' : 'people have'} joined.</p>
      <form method="get" action={staffImportPath(id)} className="context-form" aria-label="Find people from your directory">
        <label htmlFor="staff-state">Show</label>
        <select id="staff-state" name="state" defaultValue={query.state ?? ''}><option value="">Everyone</option>
          {(Object.keys(staffStateText) as (keyof typeof staffStateText)[]).map(state =>
            <option key={state} value={state}>{staffStateText[state].label} ({data.counts[state]})</option>)}</select>
        <button className="button button-secondary" type="submit">Show people</button>
      </form>
      {data.people.length === 0 ? <p>No people match.</p> :
        <ul className="context-list">{data.people.map(item => <Person key={item.id} org={id} action={`${staffImportPath(id)}/action`} name={name} item={item} />)}</ul>}
      {data.nextCursor && <p><Link className="text-link" href={staffImportHref(id, { ...query, after: data.nextCursor })}>More people</Link></p>}
      {data.counts.waiting > 0 && <p><Link className="text-link" href={emailInvitationsHref(id, { status: 'pending' })}>See the waiting invitations and their links</Link></p>}
    </>}
  </SurfaceCard>;
}

/** SCIM-001: owners connect their company's own staff directory here. */
export default async function StaffImportPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = staffImportPath(id), organization = workspacePath(id)!, parsed = staffImportQuery(await searchParams);
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const [overview, load] = await Promise.all([loadOrganizationOverview(id, identity.person.id, identityApi), loadStaffImport(id, parsed?.query ?? {}, identityApi)]);
  if (overview.state === 'signed-out' || load.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  const back = <Link className="button button-secondary button-compact" href={organization}>Back to the organization</Link>;
  if (overview.state !== 'ready' || load.state !== 'ready') {
    const closed = overview.state === 'not-found' || overview.state === 'forbidden' || load.state === 'forbidden' || load.state === 'off';
    return <AppShell active="contexts" returnTo={path} title="Staff import" description="Add and stop people from your company’s staff directory." actions={back}>
      {closed ? <AvailabilityPanel title="Staff import is not available" description="It is set up by agreement with AccessLobby, one organization at a time, and only its owners can open it." /> :
        <AvailabilityPanel title="Staff import could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />}
    </AppShell>;
  }
  const { data } = load, name = overview.data.organization.name, action = `${path}/action`;
  const error = parsed?.shown.error, notice = parsed?.shown.notice;
  const errorText = error && Object.hasOwn(staffImportErrors, error) ? staffImportErrors[error] : null;
  const noticeText = notice && Object.hasOwn(staffImportNotices, notice) ? staffImportNotices[notice] : null;
  return <AppShell active="contexts" returnTo={path} title="Staff import" description={`Add and stop people in ${name} from your company’s staff directory.`}
    personStatus={identity.person.status} actions={back}>
    {errorText && <p className="context-alert" role="alert">{errorText}</p>}
    {noticeText && <p className="context-alert context-success" role="status">{noticeText}</p>}
    {!parsed && <p className="context-alert" role="alert">Those filters are not valid, so everyone is shown.</p>}
    <section className="context-grid">
      <SurfaceCard title="Connect your directory">
        <p>In your staff directory, such as Microsoft Entra ID or Okta, add a SCIM connection with this address and a key.</p>
        <CopyIdentifier label="Address" value={data.address} copyLabel="Copy address"
          description={`Only people with an email address at ${new Intl.ListFormat('en', { type: 'disjunction' }).format(data.domains)} can be added.`} />
        <h3>Keys</h3>
        <StaffImportKey action={action} disabled={data.keys.length >= data.maxKeys} />
        {data.keys.length >= data.maxKeys && <p>You can have {data.maxKeys} keys at once. End one to create another.</p>}
        {data.keys.length === 0 ? <p>No key yet.</p> : <ul className="context-list">{data.keys.map(item => <Key key={item.id} org={id} action={action} item={item} />)}</ul>}
      </SurfaceCard>
      <People id={id} name={name} data={data} query={parsed?.query ?? {}} />
    </section>
    <details className="information-details"><summary>How staff import works</summary>
      <p>When your directory adds someone, AccessLobby invites them by email. They join with their own AccessLobby account once they accept. Everyone joins as a member; you choose administrators and owners yourself.</p>
      <p>When your directory stops or deletes someone, their membership here ends at once. Their AccessLobby account stays theirs. An owner is never removed this way: change their role first.</p>
      <p>AccessLobby keeps each person’s user name, email address and directory reference. It does not keep other details your directory sends. A stopped person’s record is deleted after 30 days.</p>
    </details>
  </AppShell>;
}
