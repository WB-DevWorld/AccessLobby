import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AppShell } from '@/components/app-shell';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { organizationChoiceLabel, sharedNames } from '@/lib/organization-facts';
import { ownerApplicationState } from '@/lib/application-lifecycle';
import { ownedApplicationFilters, ownedApplicationPageHref, ownedApplicationPagePath, ownerApplicationStatuses,
  parseOwnedApplicationPage, type OwnedApplicationPage } from '@/lib/owned-application-page';
import { withoutPrefill, wordpressPrefill } from '@/lib/wordpress-plugin';
import { dnsWait } from '@/lib/dns-wait';
import { parsePersonMoves, type PersonMoves } from '@/lib/application-moves';
import { MoveDetails, MoveNotice } from '@/components/application-moves';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Developer tools', robots: { index: false, follow: false } };

const notices: Record<string, string> = {
  requested: 'Request saved. Next, open the app below and prove its web address. AccessLobby then reviews it.',
  verified: 'Web address proven. AccessLobby reviews the app next. You need to do nothing.',
  origin_proof_missing: `We could not find the DNS record yet. ${dnsWait} Check the name and value, then try again.`,
  origin_verification_unavailable: 'Your domain’s DNS did not answer, so nothing was checked. Try again in a few minutes.',
  application_verification_unavailable: 'This app is not waiting for a proof. If you cancelled the request, send it again first.',
  public_domain_required: 'We can only connect an app with a public https address. For your own computer, make a test app instead.',
  granted: 'Entry granted. The app manages its own roles.',
  revoked: 'Entry revoked. Existing sessions follow the app’s expiry and recheck policy.',
  invalid_application_url: 'Use full https addresses for the callback and sign-out, both on the same website. Nothing was saved.',
  application_origin_mismatch: 'The callback and logout URLs must have the same origin.',
  application_path_mismatch: 'WordPress callback and logout URLs must use the same wp-login.php path.',
  invalid_application_platform: 'Choose Web application or WordPress.',
  invalid_client_id: 'Choose a unique lowercase client ID with letters, digits, hyphen or underscore.',
  invalid_application_name: 'Use an application name between 2 and 120 characters.',
  invalid_application_description: 'Use 10 to 280 characters of plain text for the short description. Nothing was saved.',
  invalid_visibility: 'Choose a valid visibility setting.',
  invalid_admission: 'Choose a valid entry policy.',
  client_id_taken: 'Another app already uses that client ID. Choose a different one. Nothing was saved.',
  too_many_application_requests: 'You already have ten requests waiting. Cancel one you no longer need, or wait for a review, then ask again.',
  person_not_found: 'We found no active account with that ID. Ask the person to copy “Your AccessLobby ID” from their account page.',
  application_not_found: 'This application is unavailable to you.',
  application_grants_unavailable: 'You can let people in one by one only when the app is on and its entry rule asks for it.',
  grant_not_found: 'That person has no access to take away. The list below shows who has.',
  invalid_expiry: 'Use a future UTC date such as 2027-01-01T18:30:00Z, or leave expiry blank.',
  organization_permission_denied: 'Only the organization’s owners and administrators can register an app for it. Choose “Me”, or ask one of them.',
  managers_required: 'Your organization has too few owners and administrators, and the time to name more has passed. Name them on its People page, then try again.',
  invalid_organization: 'Choose yourself or one of your organizations as the owner.',
  identity_unavailable: 'The result could not be confirmed. Check the current request before trying again.'
};

export default async function AppsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} {...{ returnTo: '/apps/manage' }} />;
  const query = await searchParams, filters = ownedApplicationFilters(withoutPrefill(query)), prefill = wordpressPrefill(query);
  let data: OwnedApplicationPage | null = null, response: Response | undefined;
  // OWN-005: apps a company offers to this person, read beside the list.
  const moveRead = identityApi('/v1/account/application-moves').catch((error: unknown) => error);
  if (filters) {
    try {
      response = await identityApi(ownedApplicationPagePath(filters));
      if (response.ok) data = parseOwnedApplicationPage(await response.json(), filters);
    } catch (error) {
      if (error instanceof Error && error.message === 'signed_out') return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: '/apps/manage' }} />;
    }
  }
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: '/apps/manage' }} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo="/apps/manage" />;
  let offered: PersonMoves | null = null;
  const moveResponse = await moveRead;
  if (moveResponse instanceof Response && moveResponse.ok) {
    try { offered = parsePersonMoves(await moveResponse.json()); } catch { /* Shown as not checked. */ }
  }
  const moveKey = typeof query.move === 'string' ? query.move : undefined;
  const open = offered?.moves.filter(move => move.status === 'agreeing' || move.status === 'waiting') ?? [];
  const noticeKey = typeof query.notice === 'string' ? query.notice : '';
  const notice = Object.hasOwn(notices, noticeKey) ? notices[noticeKey] : null;
  const shared = sharedNames(data?.registrationOrganizations ?? []);
  return <AppShell active="apps" title="Developer tools"
    description="Connect and manage applications you own." actions={<><Link className="button button-secondary button-compact" href="/apps/manage/requests">Requests</Link><Link className="button button-secondary button-compact" href="/apps/manage/groups">App groups</Link><Link className="button button-secondary button-compact" href="/developers">Developer guide</Link><Link className="button button-secondary button-compact" href="/apps">Back to apps</Link></>}
    personStatus={identity.person.status}>
    {notice && <p className="context-alert" role={["requested", "verified", "granted", "revoked"].includes(noticeKey) ? "status" : "alert"}>{notice}</p>}
    {!!data?.waitingRequests && <p className="context-alert" role="status">{data.waitingRequests === 1 ? '1 request waits' : `${data.waitingRequests} requests wait`} for your answer. <Link href="/apps/manage/requests">See {data.waitingRequests === 1 ? 'it' : 'them'}</Link></p>}
    {(open.length > 0 || moveKey || (moveResponse instanceof Response && !offered)) && <section id="move"><SurfaceCard title="Apps offered to you">
      <MoveNotice noticeKey={moveKey} />
      {!offered ? <AvailabilityPanel title="Offered apps could not be checked" description="Refresh to see whether a company offered you one of its apps." action={<RetryButton />} />
        : open.length === 0 ? <p>No app is waiting for you.</p> : <>
        <p>A company offers to make you the owner of its app. If you accept, it becomes yours after the waiting time, and only you manage it.</p>
        <ul className="context-list">{open.map(move => <li key={move.id}><MoveDetails move={move} returnTo="/apps/manage" recentSignIn={offered.recentSignIn} /></li>)}</ul>
      </>}
    </SurfaceCard></section>}
    <section aria-label="Applications you manage">
      <h2>Applications you manage</h2>
      <form className="context-form" method="get" action="/apps/manage" aria-label="Filter your applications">
        <label htmlFor="owned-app-search">Application name or client ID</label><input id="owned-app-search" name="q" type="search" maxLength={120} defaultValue={filters?.q ?? ''} />
        <label htmlFor="owned-app-status">Status</label><select id="owned-app-status" name="status" defaultValue={filters?.status ?? ''}>
          <option value="">All statuses</option>{ownerApplicationStatuses.map(status => <option value={status} key={status}>{ownerApplicationState(status)}</option>)}
        </select><div className="context-actions"><button className="button button-secondary" type="submit">Filter applications</button>
          <Link className="text-link" href="/apps/manage">Clear filters</Link></div>
      </form>
      {!filters || response?.status === 400 ? <p className="context-alert" role="alert">Use a valid applications page link. <Link href="/apps/manage">First page</Link></p> :
        !data ? <AvailabilityPanel title="Your applications cannot be checked" description="Try again when AccessLobby is available." action={<RetryButton />} /> : <>
          {!data.applications.length ? <p role="status">{filters.q || filters.status ? 'No applications match these filters.' : 'No applications on this page.'}</p> :
            <div className="context-grid">{data.applications.map(app => <SurfaceCard title={app.name} key={app.id}>
              <p><strong>{ownerApplicationState(app.status)}</strong> · {app.admission === 'grant_required' ? 'Grant required' : 'Open to signed-in people'}</p>
              <p><code>{app.clientId}</code></p>
              <p>Owner: {app.organization ? <strong>{app.organization.name}</strong> : 'You'}</p>
              <p><Link className="text-link" href={`/apps/manage/${app.id}`}>{app.status === 'requested' || app.status === 'cancelled' ? 'Manage request and progress' : 'View connection'}</Link></p>
              {app.status === 'active' && app.admission === 'grant_required' && <p><Link className="text-link" href={`/apps/manage/${app.id}/grants`}>Choose who can enter</Link></p>}
              <small>{app.platform === 'wordpress' ? 'WordPress' : 'Web application'} · {app.visibility === 'hidden' ? 'Hidden' : 'Discoverable'}</small>
            </SurfaceCard>)}</div>}
          <div className="context-actions" role="group" aria-label="Your application pages">
            {data.nextCursor && <Link className="button button-secondary" href={ownedApplicationPageHref(filters, data.nextCursor)}>Next page</Link>}
            {filters.after && <Link className="text-link" href={ownedApplicationPageHref(filters)}>First page</Link>}
          </div>
        </>}
    </section>
    <section className="context-grid" aria-label="Application access" id="connect">
      <SurfaceCard title="Try it first">
        <p>Make a test app and sign in to it on your own computer in about a minute. No web address and no review needed.</p>
        <Link className="button button-secondary" href="/apps/manage/tests">Open test apps</Link>
      </SurfaceCard>
      <SurfaceCard title="Connect your app">
        <p>You prove your web address, AccessLobby reviews the app, then it is switched on.</p>
        {prefill && <p className="context-alert" role="status">Filled in from your WordPress plugin. Check that these are your own site’s addresses, then save the request.</p>}
        <ActionForm className="context-form" action="/apps/action" method="post">
          <input type="hidden" name="intent" value="request" />
          {data && data.registrationOrganizations.length > 0 ? <fieldset className="choice-group">
            <legend>Who owns this app?</legend>
            {data.registrationOrganizations.map((org, index) => <label key={org.id}>
              <input type="radio" name="owner" value={org.id} defaultChecked={index === 0} required /> {organizationChoiceLabel(org, shared)}</label>)}
            <label><input type="radio" name="owner" value="me" required /> Me</label>
            <small>An organization’s owners and administrators manage its apps, so the app stays with the organization when people join or leave. Only you manage an app you own yourself; you can hand it to an organization later.</small>
          </fieldset> : <>
            <input type="hidden" name="owner" value="me" />
            <p>You will own this app. To register it for a company, <Link className="text-link" href="/contexts#create-organization">create an organization</Link> or ask to become an administrator of one first.</p>
          </>}
          <label htmlFor="app-name">Application name</label><input id="app-name" name="name" required minLength={2} maxLength={120} defaultValue={prefill?.name} />
          <label htmlFor="app-description">Short description</label>
          <textarea id="app-description" name="description" rows={3} required minLength={10} maxLength={280} aria-describedby="description-help" />
          <small id="description-help">10 to 280 characters. Say what people can do with the app. Saving this does not list the app publicly: you choose that on the app’s own page.</small>
          <label htmlFor="app-client">Client ID</label><input id="app-client" name="clientId" required pattern="[a-z0-9_\-]+" maxLength={80} autoCapitalize="none" spellCheck={false} aria-describedby="client-help" defaultValue={prefill?.clientId} /><small id="client-help">Lowercase letters, numbers, hyphens and underscores.</small>
          <label htmlFor="app-platform">Platform</label><select id="app-platform" name="platform" defaultValue={prefill ? 'wordpress' : 'web'}>
            <option value="web">Web application</option><option value="wordpress">WordPress</option>
          </select>
          <small>WordPress: the plugin’s settings page fills this form in for you. <Link className="text-link" href="/developers/wordpress">WordPress guide</Link></small>
          <label htmlFor="app-callback">Exact HTTPS callback URL</label><input id="app-callback" name="redirectUri" type="url" pattern="https://.+" required defaultValue={prefill?.callback} />
          <label htmlFor="app-logout">Exact HTTPS logout return URL</label><input id="app-logout" name="logoutUri" type="url" pattern="https://.+" required defaultValue={prefill?.logout} />
          <details className="information-details" open={Boolean(prefill)}><summary>Shared sign-out (optional)</summary><label htmlFor="app-backchannel">Backchannel logout URL (optional)</label>
          <input id="app-backchannel" name="backchannelLogoutUri" type="url" pattern="https://.+" defaultValue={prefill?.backchannel} />
          <p>Use the callback origin. Validate signed logout tokens before registering.</p></details>
          <label htmlFor="app-visibility">Visibility</label><select id="app-visibility" name="visibility">
            <option value="discoverable">Discoverable</option><option value="hidden">Hidden</option>
          </select>
          <label htmlFor="app-admission">Entry policy</label><select id="app-admission" name="admission">
            <option value="grant_required">Requires a grant</option><option value="authenticated_open">Open to authenticated people</option>
          </select>
          <button className="button button-primary" type="submit">Save app request</button>
        </ActionForm>
      </SurfaceCard>
    </section>
    <SurfaceCard title="Services and AI agents">
      <p>Let a program or an AI agent use your apps with its own identity, an end date and a stop switch.</p>
      <Link className="button button-secondary" href="/apps/manage/agents">Manage services and agents</Link>
    </SurfaceCard>
    <details className="information-details"><summary>External integrations</summary><p>External apps require a separate identity and data-sharing contract before activation.</p></details>
  </AppShell>;
}
