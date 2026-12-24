import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { accountConnectionNotices, accountConnectionsApiPath, accountConnectionsViewPath, accountConnectionView, parseAccountConnections, type AppConnections } from '@/lib/account-connections';
import { organizationChoicePage } from '@/lib/organization-choice';
import { outsideAppsEnabled, sharingPath } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Connected apps', robots: { index: false, follow: false } };

function When({ value }: { value: string }) { return <LocalTime value={value} />; }

export default async function ConnectedApps({ searchParams }: { searchParams: Promise<{ notice?: string; q?: string | string[]; after?: string | string[] }> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/apps/connected" />;
  const query = await searchParams, view = accountConnectionView(query.q, query.after);
  let data: AppConnections | null = null, status: number | undefined;
  if (view) try {
    const response = await identityApi(accountConnectionsApiPath(view)); status = response.status;
    if (response.status === 200) data = parseAccountConnections(await response.json());
  } catch { /* Never fill an unavailable list with cached data. */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo="/apps/connected" />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo="/apps/connected" />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(accountConnectionNotices, query.notice) ? query.notice : null;
  const noticeIsStatus = notice === 'disconnected' || notice === 'unchanged';
  return <AppShell active="apps" title="Connected apps" description="Apps you have signed in to with AccessLobby."
    actions={<Link className="button button-secondary button-compact" href="/apps">Browse apps</Link>}>
    <p>Your AccessLobby account is yours, not any one app’s. Each app here keeps its own account and data.</p>
    <details className="information-details"><summary>Disconnect or delete: what is the difference?</summary>
      <p><strong>Disconnect</strong> (here) ends the sign-ins AccessLobby has recorded for that app and removes it from this list. The app signs you out when it next checks with AccessLobby. An app that does not check may keep you signed in for a while. The app keeps your data there. It comes back if you sign in to the app again.</p>
      <p><strong>Delete your account in an app</strong> (inside that app) removes your data in that app only. Your AccessLobby account and your other apps stay as they are. If you sign in to that app again later, you start with a new, empty account there.</p>
      <p>Neither one deletes your AccessLobby account.</p>
    </details>
    {notice && <p className="context-alert" role={noticeIsStatus ? 'status' : 'alert'}>{accountConnectionNotices[notice]}</p>}
    {view && (view.q || view.after || (data && (data.nextCursor || data.connections.length > 6))) &&
      <form action="/apps/connected" method="get" className="context-form" role="search" aria-label="Find a connected app">
        <label htmlFor="connected-app-search">Find a connected app</label>
        <input id="connected-app-search" name="q" type="search" maxLength={80} defaultValue={view.q} placeholder="Search app names" />
        <div className="context-actions"><button className="button button-secondary" type="submit">Find apps</button>
          {(view.q || view.after) && <Link className="text-link" href="/apps/connected">Show all connected apps</Link>}</div>
      </form>}
    {!view ? <p className="context-alert" role="alert">Use an app name of up to 80 characters or a current page link. <Link className="text-link" href="/apps/connected">Start again</Link></p> :
      !data ? <AvailabilityPanel title="Connected apps could not be checked" description="Your account or the service may have changed. Try again." action={<RetryButton />} /> : <>
      <p aria-live="polite">{data.connections.length} connected app{data.connections.length === 1 ? '' : 's'}{view.q ? ` matching “${view.q}”` : ''}{view.after || data.nextCursor ? ' on this page' : ''}.</p>
      {!data.connections.length && (view.q || view.after) ? <p>No connected apps here. <Link className="text-link" href="/apps/connected">Show all connected apps</Link></p> :
        !data.connections.length ? <AvailabilityPanel title="No connected apps yet" description="Apps appear here after you sign in to them with AccessLobby."
        action={<Link className="button button-secondary" href="/apps">Browse apps</Link>} /> :
        <section className="context-grid" aria-label="Your connected apps">
          {data.connections.map(app => {
            const label = app.applicationName ?? app.clientId, scope = `disconnect-scope-${app.clientId}`;
            return <SurfaceCard title={label} key={app.clientId}>
              <dl><DataRow label="First signed in"><When value={app.firstConnectedAt} /></DataRow>
                <DataRow label="Last active"><When value={app.lastSignedInAt} /></DataRow>
                <DataRow label="Signed-in sessions">{app.currentSessions === 0 ? 'None recorded' : app.currentSessions}</DataRow></dl>
              <p><Link className="text-link" href={organizationChoicePage(app.clientId)}>Choose which organization {label} sees</Link></p>
              <details className="information-details"><summary>Disconnect {label}</summary>
                <p id={scope}>This ends your recorded sign-ins to <strong>{label}</strong> on every device. {label} signs you out when it next checks with AccessLobby. Your data in {label} stays there. To remove it, delete your account inside {label}. To undo this, sign in to {label} again.</p>
                <ActionForm action="/apps/connected/action" method="post" className="context-form recorded-session-form" pendingLabel="Disconnecting…"
                  confirmMessage={`Disconnect ${label}? It signs you out when it next checks with AccessLobby. Your data in ${label} is not deleted.`}>
                  <input type="hidden" name="intent" value="disconnect-app" /><input type="hidden" name="clientId" value={app.clientId} />
                  <input type="hidden" name="expectedVersion" value={String(app.version)} />
                  <label htmlFor={`confirm-disconnect-${app.clientId}`} className="recorded-session-confirm">
                    <input id={`confirm-disconnect-${app.clientId}`} type="checkbox" aria-describedby={scope} name="confirmDisconnect" value="yes" required /> Confirm disconnecting {label}
                  </label>
                  <button className="button button-danger" type="submit">Disconnect {label}</button>
                </ActionForm>
              </details>
            </SurfaceCard>;
          })}
        </section>}
      {data.connections.length > 0 && <p>“Last active” is the last time an app checked your sign-in. An app can do this by itself while you stay signed in.</p>}
      {(data.nextCursor || view.after) && <div className="context-actions" role="group" aria-label="Connected apps pages">
        {data.nextCursor && <Link className="button button-secondary" href={accountConnectionsViewPath({ q: view.q, after: data.nextCursor })}>Next page</Link>}
        {view.after && <Link className="text-link" href={accountConnectionsViewPath({ q: view.q })}>First page</Link>}
      </div>}
    </>}
    <div className="context-actions"><Link className="text-link" href="/apps/access">My app access</Link><Link className="text-link" href="/apps/record">What you agreed to share</Link><Link className="text-link" href="/apps/agents">AI agents acting for you</Link>{outsideAppsEnabled() && <Link className="text-link" href={sharingPath}>What you share</Link>}<Link className="text-link" href="/security">Recorded app sessions</Link><Link className="text-link" href="/security/history">Session history</Link></div>
  </AppShell>;
}
