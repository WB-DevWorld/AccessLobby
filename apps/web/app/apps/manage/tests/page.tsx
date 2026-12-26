import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { developerEnvironments } from '@/lib/developer-docs';
import { issuer } from '@/lib/oidc';
import { parseTestApplications, testApplicationNotices, testApplicationSettings, testApplicationsPath as path, testApplicationStates,
  type TestApplication, type TestApplications } from '@/lib/test-applications';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Test apps', robots: { index: false, follow: false } };

function TestCard({ app }: { app: TestApplication }) {
  const state = testApplicationStates[app.state], service = { issuer: issuer(), api: developerEnvironments.find(item => item.issuer === issuer())?.api ?? 'http://localhost:3001' };
  return <SurfaceCard title={app.name}>
    <p role="status"><StatusBadge tone={state.tone}>{state.label}</StatusBadge> {state.detail}</p>
    {(app.state === 'preparing' || app.state === 'delayed') && <p><a className="text-link" href={path}>Refresh</a></p>}
    <CopyIdentifier label="Settings for your app" value={testApplicationSettings(app, service)} copyLabel="Copy settings"
      description="None of these is a secret. Use PKCE (S256); the app has no password." />
    <p><Link className="text-link" href="/developers/connect">How to connect</Link></p>
    {app.state === 'ready' && <p>Only you and the people you let in can sign in. <Link className="text-link" href={`/apps/manage/${app.id}/grants`}>Let someone else try it</Link></p>}
    <p><small>Made <LocalTime value={app.createdAt} /></small></p>
    <ActionForm action={`${path}/action`} method="post" pendingLabel="Ending…">
      <input type="hidden" name="intent" value="end" /><input type="hidden" name="applicationId" value={app.id} />
      <button className="button button-secondary" type="submit" data-confirm={`End ${app.name}? It stops signing people in at once and cannot be started again.`}>
        End test app<span className="sr-only"> {app.name}</span></button>
    </ActionForm>
  </SurfaceCard>;
}

/** TST-001. One read for the whole page. */
export default async function TestApplicationsPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const [query, identity] = await Promise.all([searchParams, getCurrentIdentity()]);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  let data: TestApplications | null = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/application-tests'); status = response.status;
    if (response.ok) data = parseTestApplications(await response.json());
  } catch { /* Never show an unavailable list as empty. */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={path} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(testApplicationNotices, query.notice) ? query.notice : null;
  const saved = notice === 'created' || notice === 'ended';
  const shell = { active: 'apps' as const, title: 'Test apps', description: 'Try AccessLobby sign-in on your own computer, without a review.',
    actions: <Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link> };
  const message = notice && <p className={`context-alert${saved ? ' context-success' : ''}`} role={saved ? 'status' : 'alert'}>{testApplicationNotices[notice]}</p>;
  if (!data) return <AppShell {...shell}>{message}<AvailabilityPanel title="Your test apps could not be checked" description="Try again." action={<RetryButton />} /></AppShell>;
  const form = data.tests.length < data.limit ? <ActionForm className="context-form" action={`${path}/action`} method="post" pendingLabel="Making your test app…">
    <input type="hidden" name="intent" value="create" />
    <label htmlFor="test-name">Name</label><input id="test-name" name="name" required minLength={2} maxLength={100} autoComplete="off" />
    <label htmlFor="test-callback">Where sign-in returns to</label>
    <input id="test-callback" name="redirectUri" type="url" required maxLength={2048} pattern="http://(localhost|127\.0\.0\.1)(:[0-9]+)?/.*" defaultValue="http://localhost:3000/callback"
      autoCapitalize="none" spellCheck={false} aria-describedby="test-callback-help" />
    <small id="test-callback-help">An address on your own computer. Use the exact address your app listens on.</small>
    <button className="button button-primary" type="submit">Make test app</button>
  </ActionForm> : <p>You have {data.limit} test apps. End one to make another.</p>;
  return <AppShell {...shell}>
    {message}
    {data.tests.length > 0 && <section className="context-grid" aria-label="Your test apps">{data.tests.map(app => <TestCard app={app} key={app.id} />)}</section>}
    <SurfaceCard title={data.tests.length ? 'Make another' : 'Make a test app'}>{form}</SurfaceCard>
    <SurfaceCard title="Ready for real people?">
      <p>A test app stays a test app. <Link className="text-link" href="/apps/manage#connect">Register your live app</Link>: you prove its web address and AccessLobby reviews it.</p>
    </SurfaceCard>
  </AppShell>;
}
