import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationGroupNotices, applicationGroupsPath as path, parseApplicationGroups, type ApplicationGroup, type ApplicationGroups } from '@/lib/application-groups';
import { ownerApplicationState } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App groups', robots: { index: false, follow: false } };
const action = `${path}/action`;

function GroupCard({ group }: { group: ApplicationGroup }) {
  return <SurfaceCard title={group.name}>
    <p>Owner: {group.organization ? <strong>{group.organization.name}</strong> : 'You'}</p>
    <ul className="group-apps">{group.applications.map(app => <li key={app.id}>
      <p><Link className="text-link" href={`/apps/manage/${app.id}`}>{app.name}</Link>{' '}
        <StatusBadge tone={app.environment === 'test' ? 'warning' : 'success'}>{app.environment === 'test' ? 'Test' : 'Live'}</StatusBadge></p>
      <p><code>{app.clientId}</code> · {ownerApplicationState(app.status)}</p>
      {app.environment === 'test' && app.visibility === 'discoverable' && <p>This test version is set to appear in the app directory.</p>}
      <details className="information-details"><summary>Change<span className="sr-only"> {app.name}</span></summary><ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">
        <input type="hidden" name="intent" value="place" /><input type="hidden" name="applicationId" value={app.id} /><input type="hidden" name="groupId" value={group.id} />
        <label htmlFor={`version-${app.id}`}>Version<span className="sr-only"> of {app.name}</span></label>
        <select id={`version-${app.id}`} name="environment" defaultValue={app.environment!}>
          <option value="live">Live</option><option value="test">Test</option><option value="out">Take out of this group</option></select>
        <button className="button button-secondary" type="submit">Save<span className="sr-only"> {app.name}</span></button>
      </ActionForm></details></li>)}</ul>
    <details className="information-details"><summary>Rename this group</summary>
      <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">
        <input type="hidden" name="intent" value="rename" /><input type="hidden" name="groupId" value={group.id} />
        <label htmlFor={`name-${group.id}`}>Group name</label><input id={`name-${group.id}`} name="name" defaultValue={group.name} required minLength={2} maxLength={120} />
        <button className="button button-secondary" type="submit">Save name</button>
      </ActionForm></details>
  </SurfaceCard>;
}

/** DEV-006. One read for the whole page. */
export default async function ApplicationGroupsPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const [query, identity] = await Promise.all([searchParams, getCurrentIdentity()]);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  let data: ApplicationGroups | null = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/application-groups'); status = response.status;
    if (response.ok) data = parseApplicationGroups(await response.json());
  } catch { /* Never show an unavailable list as empty. */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={path} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(applicationGroupNotices, query.notice) ? query.notice : null, saved = notice === 'saved';
  const shell = { active: 'apps' as const, title: 'App groups', description: 'Keep the versions of one app together, such as its website, phone app and test version.',
    actions: <Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link> };
  const message = notice && <p className={`context-alert${saved ? ' context-success' : ''}`} role={saved ? 'status' : 'alert'}>{applicationGroupNotices[notice]}</p>;
  if (!data) return <AppShell {...shell}>{message}<AvailabilityPanel title="Your app groups could not be checked" description="Try again." action={<RetryButton />} /></AppShell>;
  const groupsFor = (organization: { id: string } | null) => data.groups.filter(group => group.organization?.id === organization?.id);
  return <AppShell {...shell}>
    {message}
    {data.truncated && <p className="context-alert" role="status">Only your first 200 apps are shown.</p>}
    {!data.groups.length && !data.ungrouped.length ? <SurfaceCard title="You have no apps yet">
      <p><Link className="text-link" href="/apps/manage">Register an app</Link> first, then group its versions here.</p></SurfaceCard> : <>
      {data.groups.length > 0 && <section className="context-grid" aria-label="Your groups">{data.groups.map(group => <GroupCard group={group} key={group.id} />)}</section>}
      {data.ungrouped.length > 0 && <section className="context-grid" aria-label="Apps without a group">
        <SurfaceCard title="Start a group">
          <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">
            <input type="hidden" name="intent" value="create" />
            <label htmlFor="group-name">Group name</label><input id="group-name" name="name" required minLength={2} maxLength={120} />
            <label htmlFor="group-app">First app</label><select id="group-app" name="applicationId" required>{data.ungrouped.map(app =>
              <option key={app.id} value={app.id}>{app.name} ({app.clientId})</option>)}</select>
            <label htmlFor="group-version">Version</label><select id="group-version" name="environment"><option value="live">Live</option><option value="test">Test</option></select>
            <button className="button button-primary" type="submit">Start group</button>
          </ActionForm></SurfaceCard>
        {data.ungrouped.filter(app => groupsFor(app.organization).length).map(app => <SurfaceCard title={app.name} key={app.id}>
          <p><code>{app.clientId}</code> · {ownerApplicationState(app.status)}</p>
          <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">
            <input type="hidden" name="intent" value="place" /><input type="hidden" name="applicationId" value={app.id} />
            <label htmlFor={`group-${app.id}`}>Add to group</label><select id={`group-${app.id}`} name="groupId" required>{groupsFor(app.organization).map(group =>
              <option key={group.id} value={group.id}>{group.name}</option>)}</select>
            <label htmlFor={`version-${app.id}`}>Version</label><select id={`version-${app.id}`} name="environment"><option value="live">Live</option><option value="test">Test</option></select>
            <button className="button button-secondary" type="submit">Add<span className="sr-only"> {app.name}</span></button>
          </ActionForm></SurfaceCard>)}
      </section>}
    </>}
    <details className="information-details"><summary>What a group and a test version mean</summary>
      <p>A group is only for you and the others who manage these apps. It changes nobody’s access. Each version keeps its own client ID, keys, entry setting, review and support contact.</p>
      <p>People use their real AccessLobby account in a test version, and have the same person ID in every version. To keep it private, register it as Hidden and require a grant.</p>
      <p><Link className="text-link" href="/developers">Use staging to test without real accounts</Link></p></details>
  </AppShell>;
}
