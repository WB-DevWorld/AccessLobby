import Link from 'next/link';
import { LocalTime } from '@/components/local-time';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { OwnerRequestAlert } from '@/components/owner-request-alert';
import { MergeAlert, RecoveryAlert } from '@/components/recovery-alert';
import { RetryButton } from '@/components/retry-button';
import { signInServiceAccountUrl } from '@/lib/sign-in-settings';
import { getCurrentAccessToken, getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { signInMethodNotices } from '@/lib/sign-in-actions';
import { readSignInMethods } from '@/lib/sign-in-methods';
import { SignInMethodsSection } from './sign-in-methods';
import { CompanySignInSection } from './company-sign-in';
import { companyNotices, readCompanyLinks } from '@/lib/company-sign-in';
import { issuer } from '@/lib/oidc';
import { accountSessionNotices, accountSessionsPath, parseAccountSessions, type AccountSessions } from '@/lib/account-sessions';
import { readDeviceNames } from '@/lib/device-names';
import { accountSessionFilters, accountSessionViewPath } from '@/lib/account-session-query';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Security', robots: { index: false, follow: false } };

function SessionDate({ value }: { value: string }) {
  return <LocalTime value={value} />;
}

export default async function Security({ searchParams }: { searchParams: Promise<{ after?: string; notice?: string; q?: string; browser?: string }> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/security" />;
  const accountUrl = signInServiceAccountUrl();
  const query = await searchParams, filters = accountSessionFilters(query.q, query.browser);
  const path = filters ? accountSessionsPath(query.after, filters) : null;
  // The person's own token reads their own methods; unknown stays unknown.
  const methods = getCurrentAccessToken().then(token => token ? readSignInMethods(token) : null).catch(() => null);
  const companies = getCurrentAccessToken().then(token => readCompanyLinks(issuer(), token)).catch(() => null);
  const devices = getCurrentAccessToken().then(token => readDeviceNames(issuer(), token)).catch(() => new Map<string, string>());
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
  const methodNotice = typeof query.notice === 'string' && Object.hasOwn(signInMethodNotices, query.notice) ? signInMethodNotices[query.notice] :
    typeof query.notice === 'string' && Object.hasOwn(companyNotices, query.notice) ? companyNotices[query.notice] : null;
  const ownMethods = await methods, deviceNames = await devices;
  const deviceOf = (session: AccountSessions['sessions'][number]) => session.signIn && deviceNames.get(session.signIn);
  return <AppShell active="security" title="Security" description="Your sign-in methods and the sessions recorded by participating apps.">
    <RecoveryAlert person={identity.person} />
    <MergeAlert person={identity.person} />
    <OwnerRequestAlert person={identity.person} />
    {methodNotice && <p className="context-alert" role={methodNotice.role}>{methodNotice.text}</p>}
    {notice && <p className="context-alert" role={['ended', 'unchanged', 'others_ended'].includes(query.notice ?? '') ? 'status' : 'alert'}>{notice}</p>}
    <SignInMethodsSection methods={ownMethods} />
    <CompanySignInSection companies={await companies} hasPassword={ownMethods ? ownMethods.password.length > 0 : null} />
    <section className="surface-card" id="recovery-key" aria-labelledby="recovery-key-title">
      <h2 id="recovery-key-title">If you lose your email address</h2>
      <p>A recovery key is the way back in when you can no longer open the email address on your account. Save one while you are signed in.</p>
      <Link className="button button-secondary" href="/security/recovery-key">Recovery key</Link>
    </section>
    <h2 id="recorded-sessions-heading">Recorded app sessions</h2>
    <p>Ending a recorded session takes effect when that app next checks it. To end this browser’s shared sign-in, use <Link href="/sign-out">sign-out choices</Link>.</p>
    <details className="information-details"><summary>How ending a recorded session works</summary>
      <p>This list covers recorded app sessions. Other devices and sign-ins may exist. Ending removes this app’s recorded session. The app’s check interval, outage grace and expiry still apply.</p>
      <p>It does not sign you out of AccessLobby, remove app access or end other apps’ sessions. You may sign in to the app again.</p>
      <p>A changed session needs a fresh review. Retrying a completed request leaves newer sign-ins alone.</p>
    </details>
    <section className="surface-card" id="other-devices" aria-labelledby="other-devices-title">
      <h2 id="other-devices-title">Sign out other devices</h2>
      <p id="other-devices-scope">Lost a phone, or signed in on a shared computer? This ends your AccessLobby sign-in, your sign-in settings and the connected apps opened with them, everywhere except this browser. Getting back in on those devices needs your password.</p>
      <p>If someone else may know your password, <Link href="/identity#account-settings">change it</Link> first.</p>
      {accountUrl && <p>To see which devices are signed in, open <a href={accountUrl} rel="noopener">sign-in settings <span aria-hidden="true">↗</span></a> and choose Device activity.</p>}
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
          <p className="hero-note">{[deviceOf(session) ?? 'Device not known', session.currentBrowser && 'This browser’s sign-in'].filter(Boolean).join(' · ')}</p>
          <dl><DataRow label="Recorded"><SessionDate value={session.createdAt} /></DataRow>
            <DataRow label="Expires"><SessionDate value={session.expiresAt} /></DataRow></dl>
          <details className="information-details"><summary>End recorded session</summary>
            <p id={`session-scope-${session.handle}`}>End this session for <strong>{session.applicationName ?? session.clientId}</strong>{deviceOf(session) && ` in ${deviceOf(session)}`}. This action applies only to the selected session.</p>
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
