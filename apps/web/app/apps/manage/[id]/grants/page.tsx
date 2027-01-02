import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { applicationGrantNotices, applicationGrantsExportHref, applicationGrantsHref, applicationGrantsQuery, parseApplicationGrants, type ApplicationGrantsPage } from '@/lib/application-grants';
import { LocalTime } from '@/components/local-time';
import { PersonLabel } from '@/components/person-name';
import { personText } from '@/lib/person-names';
import { parseEntryRequests, personCheckCode, type EntryRequests } from '@/lib/entry-requests';
import './grants.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App entry grants', robots: { index: false, follow: false } };
function UtcDate({ value }: { value: string }) { return <time dateTime={value}>{new Date(value).toISOString().replace('.000Z', 'Z')} UTC</time>; }
export default async function ApplicationGrantPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; after?: string | string[]; personId?: string | string[]; q?: string | string[] }>;
}) {
  const identity = await getCurrentIdentity();
  const { id } = await params, returnTo = `/apps/manage/${id}/grants`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  if (!lifecycleUuid(id)) notFound();
  const query = await searchParams;
  if (!applicationGrantsHref(id, query.after, query.personId, query.q)) return <AppShell active="apps" title="App entry grants" description="Manage access to your app.">
    <p className="context-alert" role="alert">Use a valid grants page link.</p><Link className="text-link" href={`/apps/manage/${id}/grants`}>First page</Link>
  </AppShell>;
  let data: ApplicationGrantsPage | null = null, response: Response | undefined;
  // ENT-001: loaded beside the grants; without them the grants still show.
  const asked: Promise<EntryRequests | null> = identityApi(`/v1/applications/${id}/entry-requests`)
    .then(async result => result.ok ? parseEntryRequests(await result.json(), id) : null).catch(() => null);
  try { response = await identityApi(`/v1/applications/${id}/grants${applicationGrantsQuery(query.after, query.q)}`); } catch { /* Retry below. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  if (response?.ok) { try { data = parseApplicationGrants(await response.json(), id); } catch { /* Do not display unconfirmed grants. */ } }
  if (!data) return <AppShell active="apps" title="App entry grants" description="Manage access to your app.">
    <AvailabilityPanel title="Entry grants unavailable" description={response?.status === 409 ? 'You can let people in one by one only when the app is on and its entry rule asks for it.' : 'Your grants could not be confirmed. Try again.'} action={<RetryButton />} />
    <Link className="text-link" href={`/apps/manage/${id}`}>See this app’s state and entry rule</Link>
  </AppShell>;
  const requests = await asked;
  const page = data, q = typeof query.q === 'string' ? query.q.trim() : '', selected = page.grants.find(row => row.personId === query.personId), notice = typeof query.notice === 'string' && Object.hasOwn(applicationGrantNotices, query.notice) ? applicationGrantNotices[query.notice] : null;
  return <AppShell active="apps" title="App entry grants" description={page.application.name}
    actions={<Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link>}>
    {notice && <p className="context-alert" role={['granted', 'revoked', 'declined'].includes(query.notice ?? '') ? 'status' : 'alert'}>{notice}</p>}
    <SurfaceCard title="People who asked" id="asked">
      {!requests ? <p role="alert">Who asked could not be checked. Reload the page to try again.</p> : !requests.waiting.length ? <p>Nobody is waiting. A person whom your app did not let in can ask at <Link className="text-link" href={`/apps/enter/${page.application.clientId}`}>this page</Link>. Give them that link.</p> : <>
        <p>AccessLobby has not checked these names. Before you say yes, ask the person for their code and compare it.</p>
        <ul className="entry-requests">{requests.waiting.map(row => <li key={row.personId}>
          <p><strong>{row.name}</strong><br />Code <strong>{personCheckCode(row.personId)}</strong>, asked <LocalTime value={row.requestedAt} /></p>
          <div className="context-actions">
            <ActionForm action="/apps/action" method="post" pendingLabel="Letting in…">
              <input type="hidden" name="intent" value="grant" /><input type="hidden" name="applicationId" value={page.application.id} /><input type="hidden" name="personId" value={row.personId} /><input type="hidden" name="grantView" value="detail" />
              <button className="button button-primary button-compact" type="submit" aria-label={`Let ${row.name} in`} data-confirm={`Let ${row.name} (code ${personCheckCode(row.personId)}) into ${page.application.name}? What they may do there stays with the app.`}>Let in</button>
            </ActionForm>
            <ActionForm action={`${returnTo}/decline`} method="post" pendingLabel="Saving…">
              <input type="hidden" name="personId" value={row.personId} />
              <button className="button button-secondary button-compact" type="submit" aria-label={`Not now for ${row.name}`}>Not now</button>
            </ActionForm>
          </div></li>)}</ul>
        {requests.truncated && <p>Showing the first 100. Answer some to see the rest.</p>}</>}
    </SurfaceCard>
    <SurfaceCard title="Grant or renew entry">
      <ActionForm key={typeof query.personId === 'string' ? query.personId : 'new-grant'} className="context-form" action="/apps/action" method="post" pendingLabel="Saving entry grant…" id="grant-editor">
        <input type="hidden" name="intent" value="grant" /><input type="hidden" name="applicationId" value={page.application.id} /><input type="hidden" name="grantView" value="detail" />
        {selected?.name && <p>Renewing entry for <strong>{selected.name}</strong>.</p>}
        <label htmlFor="entry-person">Person ID</label><input id="entry-person" name="personId" defaultValue={typeof query.personId === 'string' ? query.personId : ''} required pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}" autoCapitalize="none" spellCheck={false} aria-describedby="entry-person-help" />
        <small id="entry-person-help">The person finds it under “Your AccessLobby ID” on their account page. Easier: send them the link above, so that they ask with their name.</small>
        <label htmlFor="entry-expiry">Expiry (UTC, optional)</label><input id="entry-expiry" name="expiresAt" type="text" defaultValue={selected?.expiresAt ?? ''} maxLength={24}
          pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z" placeholder="2027-01-01T18:30:00Z" autoCapitalize="none" spellCheck={false} aria-describedby="entry-expiry-help" />
        <small id="entry-expiry-help">Blank means no expiry. Use UTC with Z, for example 2027-01-01T18:30:00Z.</small>
        <button className="button button-primary" type="submit" data-confirm="Grant or renew entry for this person? The app retains its own roles.">Grant or renew entry</button>
      </ActionForm>
    </SurfaceCard>
    <SurfaceCard title="Recorded grants">
      <p><a className="text-link" href={applicationGrantsExportHref(page.application.id)!}>Download grants CSV</a></p>
      <small>First 1,000 current stored assignments, in person ID order, with the names shown here. The download starts from the first row and may be truncated.</small>
      <p className="hero-note">Expiry and person status affect entry. Changes apply to the selected person; app sessions follow their existing checks and expiry.</p>
      <form className="context-form" method="get" action={returnTo} role="search" aria-label="Find a person in the grants">
        <label htmlFor="grant-search">Name, or start of the person ID</label><input id="grant-search" name="q" type="search" minLength={2} maxLength={80} defaultValue={q} />
        <div className="context-actions"><button className="button button-secondary" type="submit">Find</button>{q && <Link className="text-link" href={returnTo}>Show everyone</Link>}</div>
      </form>
      <p className="hero-note">You see the name on a person’s account once they have signed in to this app, or the name they gave when they asked. People choose their own name; AccessLobby does not check it.</p>
      {!page.grants.length ? <p role="status">{q ? 'Nobody here matches that.' : 'No grants on this results page.'}</p> : <div className="grant-results" role="region" aria-label="Application entry grants" tabIndex={0}>
        <table><thead><tr>{['Person', 'Person status', 'Stored grant status', 'Expiry (UTC)', 'Granted / revoked', 'Actions'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{page.grants.map(row => <tr key={row.personId}>
            <th scope="row"><PersonLabel id={row.personId} name={row.name} missing={row.signedIn ? 'No name on their account' : 'Has not signed in yet'} /></th><td>{row.personStatus}</td><td>{row.status}{row.expired && <><br /><strong>Expired</strong></>}</td>
            <td>{row.expiresAt ? <UtcDate value={row.expiresAt} /> : 'No expiry'}</td>
            <td><UtcDate value={row.grantedAt} />{row.revokedAt && <><br />Revoked: <UtcDate value={row.revokedAt} /></>}</td>
            <td><Link className="text-link" href={`${applicationGrantsHref(id, query.after, row.personId, query.q)}#grant-editor`} aria-label={`Renew entry for ${personText(row.personId, row.name)}`}>Renew</Link>
              {row.status === 'active' && <ActionForm action="/apps/action" method="post" pendingLabel="Revoking entry…">
                <input type="hidden" name="intent" value="revoke" /><input type="hidden" name="applicationId" value={page.application.id} /><input type="hidden" name="personId" value={row.personId} /><input type="hidden" name="grantView" value="detail" />
                <button className="button button-secondary button-compact" type="submit" aria-label={`Revoke entry for ${personText(row.personId, row.name)}`} data-confirm={`Revoke entry for ${personText(row.personId, row.name)}? Existing app sessions follow that app’s expiry and recheck policy.`}>Revoke entry</button>
              </ActionForm>}</td>
          </tr>)}</tbody></table>
      </div>}
      <div className="context-actions" role="group" aria-label="Grant results pagination">
        {page.nextCursor ? <Link className="button button-secondary" href={applicationGrantsHref(id, page.nextCursor, undefined, query.q)!}>Next page</Link> : <p className="hero-note">End of these results.</p>}
        <Link className="text-link" href={applicationGrantsHref(id, undefined, undefined, query.q)!}>First page</Link>
      </div>
    </SurfaceCard>
  </AppShell>;
}
