import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberIdField, MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { capabilities, capabilityLabels, companyAccessNotices, loadAccessRequests, loadCompanyApps, loadInstallationAccess,
  sourceLabels, type AccessRequest, type Assignment, type AssignmentGroup } from '@/lib/company-access';
import { loadDelegations, type Delegation } from '@/lib/company-governance';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App access', robots: { index: false, follow: false } };
const successNotices = ['approved', 'declined', 'given', 'ended', 'group_created', 'group_changed', 'lend_ended'];

/** DLG-001: what members lend each other here. Administrators can end it. */
function Lending({ org, action, delegations }: { org: string; action: string; delegations: Delegation[] }) {
  return <SurfaceCard title="Lent between colleagues" id="lending">
    {delegations.length === 0 ? <p>Nobody is lending anything in this app. Members lend from their Apps page, for up to 30 days.</p> :
      <ul className="context-list">{delegations.map(item => <li key={item.id}>
        <div><strong>{capabilityLabels[item.capability]}</strong> from <MemberName organizationId={org} id={item.delegatorPersonId} /> to <MemberName organizationId={org} id={item.delegatePersonId} /><br />
          <LocalTime value={item.startsAt} /> to <LocalTime value={item.endsAt} /></div>
        <ActionForm action={action} method="post" pendingLabel="Ending…">
          <input type="hidden" name="intent" value="end-delegation" /><input type="hidden" name="delegationId" value={item.id} />
          <button className="button button-secondary" type="submit" data-confirm="End this lending now? The colleague loses it straight away.">End</button>
        </ActionForm>
      </li>)}</ul>}
  </SurfaceCard>;
}

function Requests({ org, action, self, requests }: { org: string; action: string; self: string; requests: AccessRequest[] }) {
  const open = requests.filter(item => item.state === 'requested');
  return <SurfaceCard title="Requests waiting" id="requests">
    {open.length === 0 ? <p>No requests are waiting. Members ask from their organization’s Apps page.</p> :
      <ul className="context-list">{open.map(item => <li key={item.id}>
        <div><strong>{capabilityLabels[item.capability]}</strong> for {item.days} days<br />Asked by <MemberName organizationId={org} id={item.personId} />{item.personId === self ? ' · You' : ''}</div>
        <p>“{item.reason}”</p>
        <p>Asked <LocalTime value={item.requestedAt} /> · Open until <LocalTime value={item.expiresAt} /></p>
        {item.personId === self ? <p>Another owner or administrator needs to decide on your own request.</p> :
          <ActionForm className="context-form" action={action} method="post" pendingLabel="Recording decision…">
            <input type="hidden" name="requestId" value={item.id} />
            <label htmlFor={`note-${item.id}`}>Note to the person (optional)</label>
            <input id={`note-${item.id}`} name="note" maxLength={500} />
            <div className="context-actions">
              <button className="button button-primary" name="intent" value="approve" type="submit"
                data-confirm={`Approve ${capabilityLabels[item.capability]} for ${item.days} days?`}>Approve</button>
              <button className="button button-secondary" name="intent" value="decline" type="submit">Decline</button>
            </div>
          </ActionForm>}
      </li>)}</ul>}
  </SurfaceCard>;
}

function People({ org, action, revision, assignments, groups }: { org: string; action: string; revision: string; assignments: Assignment[]; groups: AssignmentGroup[] }) {
  const names = new Map(groups.map(group => [group.id, group.label]));
  const people = [...new Set(assignments.map(item => item.personId))];
  return <SurfaceCard title="Who has access" id="people">
    {people.length === 0 ? <p>Nobody has access yet. Give it below, or approve a request.</p> :
      <ul className="context-list">{people.map(person => <li key={person}>
        <div><MemberName organizationId={org} id={person} /></div>
        <ul className="plain-list">{assignments.filter(item => item.personId === person).map(item => <li key={item.id}>
          <strong>{capabilityLabels[item.capability]}</strong> · {item.sourceKind === 'group' ? `Through ${names.get(item.groupId ?? '') ?? 'a group'}` : sourceLabels.direct}
          {' · '}{item.expired ? <StatusBadge tone="neutral">Expired</StatusBadge> : <>until <LocalTime value={item.expiresAt} /></>}
          <ActionForm className="inline-form" action={action} method="post" pendingLabel="Ending…">
            <input type="hidden" name="intent" value="end" /><input type="hidden" name="assignmentId" value={item.id} />
            <input type="hidden" name="authorityRevision" value={revision} />
            <button className="button button-secondary button-compact" type="submit"
              data-confirm={`End ${capabilityLabels[item.capability]} for this person? The app is told straight away.`}>End</button>
          </ActionForm>
        </li>)}</ul>
      </li>)}</ul>}
  </SurfaceCard>;
}

function Give({ org, action, revision, groups }: { org: string; action: string; revision: string; groups: AssignmentGroup[] }) {
  return <SurfaceCard title="Give access" id="give">
    <p>Access always has an end date; you can end it sooner.</p>
    <ActionForm className="context-form" action={action} method="post" pendingLabel="Giving access…">
      <input type="hidden" name="intent" value="give" /><input type="hidden" name="authorityRevision" value={revision} />
      <label htmlFor="give-person">Person</label>
      <MemberIdField organizationId={org} id="give-person" />
      <label htmlFor="give-capability">What they can do</label>
      <select id="give-capability" name="capability" required defaultValue="">
        <option value="" disabled>Choose one</option>
        {capabilities.map(capability => <option key={capability} value={capability}>{capabilityLabels[capability]}</option>)}
      </select>
      {groups.length > 0 && <>
        <label htmlFor="give-group">Because they are in (optional)</label>
        <select id="give-group" name="groupId" defaultValue="" aria-describedby="give-group-help">
          <option value="">Give it to them directly</option>
          {groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
        </select>
        <small id="give-group-help">Access given through a group ends when they leave the group.</small>
      </>}
      <label htmlFor="give-days">For how many days</label>
      <input id="give-days" name="days" type="number" inputMode="numeric" required min={1} max={400} defaultValue={90} />
      <button className="button button-primary" type="submit">Give access</button>
    </ActionForm>
  </SurfaceCard>;
}

function Groups({ org, action, installationRevision, groups }: { org: string; action: string; installationRevision: string; groups: AssignmentGroup[] }) {
  return <SurfaceCard title="Groups" id="groups">
    <p>A group is a named list of people, such as “Sales team”. Groups are only for this app and never come from organization roles.</p>
    {groups.length > 0 && <ul className="context-list">{groups.map(group => <li key={group.id}>
      <div><strong>{group.label}</strong> · {group.termIds.length} {group.termIds.length === 1 ? 'person' : 'people'}</div>
      {group.followsUnit ? <p>Follows a branch, department or team: people join and leave it there.</p> : <ActionForm className="context-form" action={action} method="post" pendingLabel="Updating group…">
        <input type="hidden" name="groupId" value={group.id} /><input type="hidden" name="groupRevision" value={group.revision} />
        <label htmlFor={`group-person-${group.id}`}>Person</label>
        <MemberIdField organizationId={org} id={`group-person-${group.id}`} />
        <div className="context-actions">
          <button className="button button-secondary" name="intent" value="group-add" type="submit">Add to group</button>
          <button className="button button-secondary" name="intent" value="group-remove" type="submit"
            data-confirm={`Remove this person from ${group.label}? Access they had through it ends.`}>Remove from group</button>
        </div>
      </ActionForm>}
    </li>)}</ul>}
    <ActionForm className="context-form" action={action} method="post" pendingLabel="Creating group…">
      <input type="hidden" name="intent" value="create-group" /><input type="hidden" name="installationRevision" value={installationRevision} />
      <label htmlFor="group-label">New group name</label>
      <input id="group-label" name="label" required minLength={2} maxLength={70} />
      <button className="button button-secondary" type="submit">Create group</button>
    </ActionForm>
  </SurfaceCard>;
}

export default async function InstallationAccessPage({ params, searchParams }: {
  params: Promise<{ id: string; installationId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source, installationId: installationSource } = await params;
  if (!workspaceUuid(source) || !workspaceUuid(installationSource)) notFound();
  const id = source.toLowerCase(), installationId = installationSource.toLowerCase();
  const path = workspacePath(id)!, page = `${path}/apps/${installationId}`, action = `${page}/action`;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const [apps, access, requests, lending] = await Promise.all([loadCompanyApps(id, identityApi), loadInstallationAccess(installationId, identityApi),
    loadAccessRequests(installationId, identityApi), loadDelegations(installationId, identityApi)]);
  if ([apps, access, requests, lending].some(result => result.state === 'signed-out')) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  const installation = apps.state === 'ready' ? apps.data.installations.find(item => item.id === installationId && item.state === 'confirmed') : undefined;
  const back = <Link className="button button-secondary button-compact" href={`${path}/apps`}>All apps</Link>;
  if (apps.state !== 'ready' || access.state === 'unavailable' || requests.state === 'unavailable' || lending.state === 'unavailable') {
    return <AppShell active="contexts" title="App access" description="Who can do what in this app." actions={back}>
      <AvailabilityPanel title="Access could not be checked" description="Nothing has changed. Please try again before giving or ending access." action={<RetryButton />} />
    </AppShell>;
  }
  if (!installation || !apps.data.canManage || access.state !== 'ready' || requests.state !== 'ready' || lending.state !== 'ready') {
    return <AppShell active="contexts" title="App access" description="Who can do what in this app." actions={back}>
      <AvailabilityPanel title="You cannot manage this app here" description="Only the organization’s owners and administrators manage access, and only for apps the organization has confirmed." />
    </AppShell>;
  }
  const query = await searchParams;
  const key = typeof query.notice === 'string' && Object.hasOwn(companyAccessNotices, query.notice) ? query.notice : null;
  const success = key !== null && successNotices.includes(key);
  return <AppShell active="contexts" title={`${installation.applicationName} access`}
    description={`Who in ${apps.data.organizationName} can do what in ${installation.applicationName}.`} personStatus={identity.person.status} actions={back}>
    {key && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{companyAccessNotices[key]}</p>}
    <p className="hero-note">From {installation.publisherName} · Workspace <code>{installation.workspaceBindingRef}</code></p>
    <nav className="context-actions" aria-label="More for this app">
      <Link className="button button-secondary button-compact" href={`${path}/structure`}>Give to a whole team</Link>
      <Link className="button button-secondary button-compact" href={`${page}/reviews`}>Access reviews</Link>
      <Link className="button button-secondary button-compact" href={`${page}/rules`}>Job rules</Link>
    </nav>
    <section className="context-grid">
      <Requests org={id} action={action} self={identity.person.id} requests={requests.data.requests} />
      <People org={id} action={action} revision={access.data.authorityRevision} assignments={access.data.assignments} groups={access.data.groups} />
      <Give org={id} action={action} revision={access.data.authorityRevision} groups={access.data.groups.filter(group => !group.followsUnit)} />
      <Groups org={id} action={action} installationRevision={installation.revision!} groups={access.data.groups} />
      <Lending org={id} action={`${page}/governance`} delegations={lending.data} />
    </section>
    <details className="information-details"><summary>How changes reach the app</summary>
      <p>Every change is recorded and the app is told. The app asks AccessLobby again before each sensitive action, so ended access stops working within seconds.</p>
      <p>When someone leaves {apps.data.organizationName}, everything they had here ends at once.</p>
    </details>
  </AppShell>;
}
