import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { Code } from '@/components/developer-docs';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { authorityNoticeNotices, authorityNoticeProblems, authorityNoticeSuccesses, parseAuthorityNoticeSettings, type AuthorityNoticeSettings } from '@/lib/authority-notices';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Access change notices', robots: { index: false, follow: false } };

const example = `{
  "contract": "accesslobby.authority-notice.v0.1",
  "eventId": "…", "audience": "<your app's ID>",
  "stream": { "kind": "organization", "id": "…" },
  "revision": "12", "kind": "membership.ended",
  "recordedAt": "2026-12-25T10:00:00.000Z"
}`;

/** DLV-001. States: unavailable, no address, address saved while sending is off, sending, problems, app not active. */
export default async function AuthorityNoticesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/notices`, action = `${returnTo}/action`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: AuthorityNoticeSettings | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/authority-notices`); status = response.status;
    if (response.ok) data = parseAuthorityNoticeSettings(await response.json(), id);
  } catch { /* Never show an unknown address as none. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(authorityNoticeNotices, query.notice) ? query.notice : null, success = authorityNoticeSuccesses.includes(notice ?? '');
  const message = notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{authorityNoticeNotices[notice]}</p>;
  if (!data) return <AppShell active="apps" title="Access change notices" description="Tell your app when someone’s access changes." actions={back}>{message}
    <AvailabilityPanel title="The notice settings could not be checked" description="Nothing has changed for your app. Try again." action={<RetryButton />} />
  </AppShell>;
  const { address, deliveries, sending } = data;
  return <AppShell active="apps" title="Access change notices" description={data.application.name} actions={back}>
    {message}
    {!sending && <p className="context-alert" role="status"><strong>Not sending yet.</strong> AccessLobby does not send these notices yet. You can save an address now; changes are kept and sent once sending starts.</p>}
    <section className="context-grid connection-columns" aria-label="Notices">
      <SurfaceCard title="Where notices go">
        {address ? <>
          <p><StatusBadge tone={sending ? 'success' : 'neutral'}>{sending ? 'Sending' : 'Saved, not sending'}</StatusBadge></p>
          <p className="connection-check-time"><code>{address.url}</code></p>
          <p className="connection-check-time">Saved <LocalTime value={address.setAt} /></p>
        </> : <p>No address. Your app is not told when access changes; it should check access each time it matters.</p>}
        <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving address…">
          <input type="hidden" name="intent" value="save" />
          <label htmlFor="notice-url">{address ? 'New address' : 'Address'}</label>
          <input id="notice-url" name="url" type="url" inputMode="url" required maxLength={500} autoComplete="off" spellCheck={false}
            pattern="https://.+" placeholder="https://shop.example.com/accesslobby/notices" aria-describedby="notice-url-help" />
          <p id="notice-url-help" className="connection-check-time">A public https address, with no port. We do not follow redirects.</p>
          <button className="button button-primary" type="submit">Save address</button>
        </ActionForm>
        {address && <ActionForm action={action} method="post" pendingLabel="Removing address…">
          <input type="hidden" name="intent" value="clear" />
          <button className="button button-danger button-compact" type="submit" data-confirm="Remove this address? Your app will no longer be told when access changes.">Remove address</button>
        </ActionForm>}
      </SurfaceCard>
      <SurfaceCard title="Deliveries">
        <dl className="connection-checks">
          <div><dt>Waiting</dt><dd>{deliveries.waiting}</dd></div>
          <div><dt>Delivered</dt><dd>{deliveries.delivered}</dd></div>
          <div><dt>Stopped after failing</dt><dd>{deliveries.stopped}</dd></div>
        </dl>
        {deliveries.lastProblem && <p className="context-alert" role="status"><strong>Last problem:</strong> {authorityNoticeProblems[deliveries.lastProblem] ?? 'Your app could not take the notice.'}</p>}
      </SurfaceCard>
    </section>
    <details className="information-details"><summary>What your app receives</summary>
      <p>When someone joins or leaves a company that uses your app, gets or loses entry, or their account is suspended, AccessLobby sends a short POST:</p>
      <Code label="Example notice">{example}</Code>
      <p>A notice holds no names or grants. It only says that something changed: check access again from your server, and answer with any 2xx status. Drop an <code>eventId</code> you have already seen. A failed send is tried again, up to 8 times over about an hour.</p>
    </details>
  </AppShell>;
}
