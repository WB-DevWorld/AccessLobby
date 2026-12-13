import Link from 'next/link';
import { LocalTime } from '@/components/local-time';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { signInServiceAccountUrl } from '@/lib/sign-in-settings';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { accountSessionNotices, accountSessionsPath, parseAccountSessions, type AccountSessions } from '@/lib/account-sessions';
import { accountSessionFilters, accountSessionViewPath } from '@/lib/account-session-query';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Recorded app sessions', robots: { index: false, follow: false } };

function SessionDate({ value }: { value: string }) {
  return <LocalTime value={value} />;
}

export default async function Security({ searchParams }: { searchParams: Promise<{ after?: string; notice?: string; q?: string; browser?: string }> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/security" />;
  const accountUrl = signInServiceAccountUrl();
  const query = await searchParams, filters = accountSessionFilters(query.q, query.browser);
  const path = filters ? accountSessionsPath(query.after, filters) : null;
  let result: AccountSessions | null = null, cursorChanged = false;
  if (path) {
    try {
      const response = await identityApi(path);
      if (response.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo="/security" />;
      if (response.status === 200) result = parseAccountSessions(await response.json(), query.after);
      else if (response.status === 400) cursorChanged = (await response.json())?.error === 'invalid_account_session_cursor';
    }
    catch { /* Never fill an unavailable list with cached identity/session data. */ }
  }
  const notice = typeof query.notice === 'string' && Object.hasOwn(accountSessionNotices, query.notice) ? accountSessionNotices[query.notice] : null;
  return <AppShell active="security" title="Recorded app sessions" description="Your unexpired sessions recorded by participating apps.">
    {notice && <p className="context-alert" role={['ended', 'unchanged', 'others_ended'].includes(query.notice ?? '') ? 'status' : 'alert'}>{notice}</p>}
    <p>Ending one recorded session below takes effect when that app next checks it. To end this browser’s shared sign-in, use <Link href="/sign-out">sign-out choices</Link>.</p>
    <details className="information-details"><summary>How ending a recorded session works</summary>
      <p>This list covers recorded app sessions. Other devices and sign-ins may exist. Ending removes this app’s recorded session. The app’s check interval, outage grace and expiry still apply.</p>
      <p>It does not sign you out of AccessLobby, remove app access or end other apps’ sessions. You may sign in to the app again.</p>
      <p>A changed session needs a fresh review. Retrying a completed request leaves newer sign-ins alone.</p>
    </details>
    <section className="surface-card" id="other-devices" aria-labelledby="other-devices-title">
      <h2 id="other-devices-title">Sign out other devices</h2>
      <p id="other-devices-scope">Lost a phone, or signed in on a shared computer? This ends your AccessLobby sign-in, and the connected apps opened with it, everywhere except this browser. Getting back in on those devices needs your password.</p>
      <p>If someone else may know your password, <Link href="/identity#account-settings">change it</Link> first.</p>
      {accountUrl && <p>One page can stay open on a lost device: sign-in settings, where your name and email are kept. To close it too, open <a href={accountUrl} rel="noopener">sign-in settings <span aria-hidden="true">↗</span></a>, choose Device activity and sign out that device.</p>}
      <ActionForm action="/security/devices/action" method="post" className="context-form recorded-session-form" pendingLabel="Signing out other devices…"
        confirmMessage="Sign out every other device? This browser stays signed in. Anything unsaved in an app on another device may be lost.">
        <input type="hidden" name="intent" value="sign-out-other-devices" />
        <label htmlFor="confirm-other-devices" className="recorded-session-confirm">
          <input id="confirm-other-devices" type="checkbox" aria-describedby="other-devices-scope" name="confirmOthers" value="yes" required /> Sign out everywhere except this browser
        </label>
        <button className="button button-danger" type="submit">Sign out other devices</button>
      </ActionForm>
    </section>
    <form action="/security" method="get" className="context-form" role="search" aria-label="Find recorded app sessions">
      <label htmlFor="recorded-session-search">Find an app</label>
      <input id="recorded-session-search" name="q" type="search" maxLength={80} defaultValue={filters?.q ?? ''} placeholder="Search app names" />
      <label htmlFor="recorded-session-browser">Browser scope</label>
      <select id="recorded-session-browser" name="browser" defaultValue={filters?.browser ?? 'all'}>
        <option value="all">All recorded sessions</option><option value="current">This browser’s sign-in</option>
      </select>
      <div className="context-actions"><button className="button button-secondary" type="submit">Find sessions</button><Link className="text-link" href="/security">Clear filters</Link></div>
    </form>
    {!path ? <p className="context-alert" role="alert">Use valid filters or a current results link. <Link href="/security">Start again</Link></p> : cursorChanged && filters ?
      <AvailabilityPanel title="These results changed" description="A recorded session may have expired or ended. Start from the current matching sessions."
        action={<Link className="button button-secondary" href={accountSessionViewPath(filters)!}>First matching page</Link>} /> : !result ?
      <AvailabilityPanel title="Recorded sessions could not be checked" description="Your account or the service may have changed. Try again." action={<RetryButton />} /> : <>
      <p aria-live="polite">{result.sessions.length} recorded app session{result.sessions.length === 1 ? '' : 's'} on this page.</p>
      {!result.sessions.length ? <p>{filters?.q || filters?.browser === 'current' ? 'No recorded app sessions match these filters.' : 'No unexpired app sessions are recorded.'}</p> : <section className="context-grid" aria-label="Your recorded app sessions">
        {result.sessions.map(session => <SurfaceCard title={session.applicationName ?? session.clientId} key={session.handle}>
          {session.currentBrowser && <p className="hero-note">This browser’s sign-in</p>}
          <dl><DataRow label="Recorded"><SessionDate value={session.createdAt} /></DataRow>
            <DataRow label="Expires"><SessionDate value={session.expiresAt} /></DataRow></dl>
          <details className="information-details"><summary>End recorded session</summary>
            <p id={`session-scope-${session.handle}`}>End this session for <strong>{session.applicationName ?? session.clientId}</strong>. This action applies only to the selected session.</p>
            <ActionForm action="/security/action" method="post" className="context-form recorded-session-form" pendingLabel="Ending recorded session…"
              confirmMessage={`End this recorded session for ${session.applicationName ?? session.clientId}? The app applies this on its next session check. You can sign in again.`}>
              <input type="hidden" name="intent" value="end-recorded-session" /><input type="hidden" name="handle" value={session.handle} />
              <input type="hidden" name="expectedState" value={session.expectedState} />
              {filters?.q && <input type="hidden" name="q" value={filters.q} />}
              {filters?.browser === 'current' && <input type="hidden" name="browser" value="current" />}
              <label htmlFor={`confirm-session-${session.handle}`} className="recorded-session-confirm">
                <input id={`confirm-session-${session.handle}`} type="checkbox" aria-describedby={`session-scope-${session.handle}`} name="confirmEnd" value="yes" required /> Confirm ending this recorded session
              </label>
              <button className="button button-danger" type="submit">End recorded session</button>
            </ActionForm>
          </details>
        </SurfaceCard>)}
      </section>}
      <div className="context-actions" role="group" aria-label="Recorded session pagination">
        {result.nextCursor && filters && <Link className="button button-secondary" href={accountSessionViewPath(filters, result.nextCursor)!}>Next page</Link>}
        {query.after && filters && <Link className="text-link" href={accountSessionViewPath(filters)!}>First matching page</Link>}
      </div>
    </>}
    <div className="context-actions"><Link className="text-link" href="/security/history">Session history</Link><Link className="text-link" href="/account">Your account</Link></div>
  </AppShell>;
}
