import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { LocalTime } from '@/components/local-time';
import { isPublicRegistrationEnabled } from '@/lib/features';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationSignupNotices, effectiveSignup, signupChangeEffect, parseApplicationSignupDetail, type ApplicationSignupDetail } from '@/lib/application-signup';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { organizationChoiceLabel, sharedNames } from '@/lib/organization-facts';
import { applicationLifecycleNotices, lifecycleUuid, ownerApplicationState, parseApplicationLifecycle } from '@/lib/application-lifecycle';
import { ownerProgressCopy, parseOwnerApplicationProgress, type OwnerApplicationProgress } from '@/lib/owner-application-progress';
import { applicationTransferNotices, parseApplicationTransferState, type ApplicationTransferState } from '@/lib/application-transfers';
import { issuer } from '@/lib/oidc';
import { pluginService } from '@/lib/wordpress-plugin';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Manage application request', robots: { index: false, follow: false } };

/** ADR 033: the owner's own sign-up switch. Every state is explicit: loading
 * (route loading UI), failure, open, closed, overridden by AccessLobby, no change. */
function SignupCard({ appId, detail, noticeKey }: { appId: string; detail: ApplicationSignupDetail | null; noticeKey?: string }) {
  const notice = typeof noticeKey === 'string' && Object.hasOwn(applicationSignupNotices, noticeKey) ? applicationSignupNotices[noticeKey] : null;
  const success = ['opened', 'closed', 'unchanged'].includes(noticeKey ?? '');
  if (!detail) return <section id="signup"><SurfaceCard title="Sign-up">
    {notice && <p className="context-alert" role="alert">{notice}</p>}
    <p className="context-alert" role="alert">The sign-up setting could not be checked. <a className="text-link" href={`/apps/manage/${appId}#signup`}>Try again</a></p>
  </SurfaceCard></section>;
  const { application: app } = detail, open = app.signup.open;
  const accessLobbyOpen = isPublicRegistrationEnabled() && detail.accessLobbySignupOpen, state = effectiveSignup(app, accessLobbyOpen);
  return <section id="signup"><SurfaceCard title="Sign-up">
    {notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{notice}</p>}
    <p><StatusBadge tone={state.tone}>{state.label}</StatusBadge></p>
    <p>{state.detail}</p>
    <dl>
      <DataRow label="People on record">{detail.members === 1 ? '1 person' : `${detail.members} people`} so far. Counts everyone who has entered or been given access, also if they no longer use the app.</DataRow>
      {app.signup.changedAt && <DataRow label="Last changed"><LocalTime value={app.signup.changedAt} /> by {app.signup.changedAs === 'operator' ? 'an AccessLobby administrator' : 'the app owner'}</DataRow>}
    </dl>
    {detail.canChange ? <ActionForm className="context-form" action={`/apps/manage/${app.id}/signup/action`} method="post"
      pendingLabel={open ? 'Closing sign-up…' : 'Opening sign-up…'}>
      <input type="hidden" name="intent" value="change-signup" /><input type="hidden" name="expectedVersion" value={app.signup.version} />
      <input type="hidden" name="open" value={open ? 'false' : 'true'} />
      <button className={`button ${open ? 'button-danger' : 'button-primary'}`} type="submit"
        data-confirm={`${open ? 'Close' : 'Open'} sign-up for ${app.name}? ${signupChangeEffect(app, accessLobbyOpen)}`}>
        {open ? 'Close sign-up' : 'Open sign-up'}</button>
    </ActionForm> : <p>{app.status === 'cancelled' ? 'Resubmit this request to manage sign-up.' : 'Sign-up for AccessLobby itself is managed by AccessLobby administrators.'}</p>}
    <details className="information-details"><summary>What sign-up controls</summary>
      <p>Sign-up decides whether new accounts can be started from this app and, when any signed-in person may enter, whether people who have never entered can join. It is separate from the entry policy (who may enter) and visibility (who sees the app listed).</p>
      {app.admission === 'grant_required'
        ? <p>This app needs an entry grant for each person. Opening sign-up does not let anyone in without one, and closing it does not end a grant. If a grant expires or is revoked, that person cannot enter, even if they entered before.</p>
        : <p>When it is closed, AccessLobby will not create a new account started from this app, and people who have never entered it are refused. People who already entered keep entering.</p>}
      <p>AccessLobby can refuse entry only when the app asks it at sign-in. An app that does not ask must check people itself.</p>
      <p>AccessLobby administrators can also open or close it. AccessLobby can close new accounts for everyone, which no app setting overrides.</p>
    </details>
  </SurfaceCard></section>;
}

/** OWN-002: who owns the app, and handing a personal app to an
 * organization. States: unavailable, organization-owned, request waiting,
 * no organization to offer, and the form. Nothing changes until the
 * organization accepts, and the copy says so. */
function OwnerCard({ appId, appName, state, noticeKey }: { appId: string; appName: string; state: ApplicationTransferState | null; noticeKey?: string }) {
  const notice = typeof noticeKey === 'string' && Object.hasOwn(applicationTransferNotices, noticeKey) ? applicationTransferNotices[noticeKey] : null;
  const success = ['requested', 'cancelled'].includes(noticeKey ?? '');
  const action = `/apps/manage/${appId}/transfer/action`;
  return <section id="owner"><SurfaceCard title="Owner">
    {notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{notice}</p>}
    {!state ? <p className="context-alert" role="alert">The owner could not be checked. <a className="text-link" href={`/apps/manage/${appId}#owner`}>Try again</a></p>
    : state.owner.kind === 'organization' ? <>
      <p><StatusBadge tone="success">Organization</StatusBadge></p>
      <p><strong>{state.owner.organizationName}</strong> owns this app. Its owners and administrators manage it, so it stays with the organization when people join or leave.</p>
    </> : state.transfer ? <>
      <p><StatusBadge tone="warning">Waiting for {state.transfer.organizationName}</StatusBadge></p>
      <p>You asked <strong>{state.transfer.organizationName}</strong> to take this app. You still own it until one of their owners or administrators accepts. The request ends <LocalTime value={state.transfer.expiresAt} />.</p>
      <ActionForm action={action} method="post" pendingLabel="Withdrawing request…">
        <input type="hidden" name="intent" value="cancel" />
        <button className="button button-secondary" type="submit" data-confirm={`Withdraw the request to ${state.transfer.organizationName}? ${appName} stays yours.`}>Withdraw request</button>
      </ActionForm>
    </> : <>
      <p><StatusBadge tone="neutral">Personal</StatusBadge></p>
      <p>You own this app personally. Only you can manage it.</p>
      {state.eligibleOrganizations.length === 0 ? <p>To hand it to a company, first join or <Link className="text-link" href="/organizations/create">create an organization</Link>.</p> :
        <ActionForm className="context-form" action={action} method="post" pendingLabel="Sending request…">
          <input type="hidden" name="intent" value="request" />
          <label htmlFor="transfer-organization">Hand this app to</label>
          <select id="transfer-organization" name="organizationId" required defaultValue={state.eligibleOrganizations.length === 1 ? state.eligibleOrganizations[0]!.id : ''}>
            {state.eligibleOrganizations.length > 1 && <option value="" disabled>Choose an organization</option>}
            {state.eligibleOrganizations.map(org => <option key={org.id} value={org.id}>{organizationChoiceLabel(org, sharedNames(state.eligibleOrganizations))}</option>)}
          </select>
          <button className="button button-secondary" type="submit"
            data-confirm={`Ask this organization to take ${appName}? Once an owner or administrator accepts, they manage it and you keep access only through your role there.`}>Send request</button>
        </ActionForm>}
      <details className="information-details"><summary>What handing over changes</summary>
        <p>The organization’s owners or administrators have 7 days to accept. Until then nothing changes and you can withdraw the request.</p>
        <p>After they accept, people who use the app see no change. The organization’s owners and administrators manage it, and you manage it only while you hold one of those roles. A request that is waiting for review needs a fresh review.</p>
      </details>
    </>}
  </SurfaceCard></section>;
}

export default async function ApplicationRequest({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; signup?: string; transfer?: string }>;
}) {
  const { id } = await params;
  if (!lifecycleUuid(id)) notFound();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} {...{ returnTo: `/apps/manage/${id}` }} />;
  let application = null;
  let response: Response | undefined;
  try { response = await identityApi(`/v1/applications/${id}`); } catch { /* Show a retryable registry state. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} />;
  if (response?.ok) {
    try { application = parseApplicationLifecycle(await response.json()); } catch { /* Do not assert malformed registry data. */ }
  }
  if (!application || application.id.toLowerCase() !== id.toLowerCase()) return <AppShell active="apps" title="Application request" description="Manage your app connection.">
    <AvailabilityPanel title="The application request could not be loaded" description="Your access may have changed, or the registry may be unavailable. Try again." action={<RetryButton />} />
  </AppShell>;
  const app = application;
  // Progress, sign-up and owner are independent reads of the same app: start all three now.
  // Each settles to a Response or the thrown error so the checks below keep their order.
  const settle = (path: string) => identityApi(path).catch((error: unknown) => error);
  const [progressRead, signupRead, ownerRead] = [settle(`/v1/applications/${id}/progress`), settle(`/v1/applications/${id}/signup`),
    settle(`/v1/applications/${id}/transfer`)];
  let progress: OwnerApplicationProgress | null = null;
  try {
    const checked = await progressRead;
    if (!(checked instanceof Response)) throw checked;
    if (checked.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
    if (checked.status === 403) return <AccountAccessState result={{ state: 'restricted' }} />;
    if (checked.ok) progress = parseOwnerApplicationProgress(await checked.json(), app);
  } catch (error) {
    if (error instanceof Error && error.message === 'signed_out') return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
  }
  let signup: ApplicationSignupDetail | null = null;
  try {
    const checked = await signupRead;
    if (!(checked instanceof Response)) throw checked;
    if (checked.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
    if (checked.ok) signup = parseApplicationSignupDetail(await checked.json());
    if (signup && signup.application.id !== app.id.toLowerCase()) signup = null;
  } catch (error) {
    if (error instanceof Error && error.message === 'signed_out') return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
  }
  let ownerState: ApplicationTransferState | null = null;
  try {
    const checked = await ownerRead;
    if (!(checked instanceof Response)) throw checked;
    if (checked.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
    if (checked.ok) ownerState = parseApplicationTransferState(await checked.json(), app.id);
  } catch (error) {
    if (error instanceof Error && error.message === 'signed_out') return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
  }
  const editable = ['requested', 'cancelled'].includes(app.status) && app.trustClass === 'unreviewed';
  const query = await searchParams;
  const noticeKey = query.notice;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(applicationLifecycleNotices, noticeKey) ? applicationLifecycleNotices[noticeKey] : null;
  const hidden = <><input type="hidden" name="applicationId" value={app.id} /><input type="hidden" name="expectedConfigurationHash" value={app.configurationHash} /></>;
  return <AppShell active="apps" title={app.name} description={editable ? 'Manage your inactive app request.' : 'Your registered app connection.'}
    actions={<Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link>}>
    {notice && <p className="context-alert" role={['edited', 'cancelled', 'resubmitted', 'unchanged'].includes(noticeKey ?? '') ? 'status' : 'alert'}>{notice}</p>}
    <SurfaceCard title="Connection progress">
      {progress ? <>
        <p role="status"><strong>{ownerProgressCopy[progress.phase].title}</strong></p><p>{ownerProgressCopy[progress.phase].description}</p>
        <ol>
          <li>Request: {ownerApplicationState(app.status)}.</li>
          <li>Domain proof: {progress.recordedProof.matchesCurrentCallback ? 'A matching domain check is recorded.' : 'Current matching proof is not recorded.'}</li>
          <li>Independent review: {progress.approvalCurrent ? 'Current approval is recorded.' : progress.review?.recordedDecision === 'approved' ?
            'Approval is recorded, but is no longer current for this request.' : progress.review?.recordedDecision === 'rejected' ? 'A rejection is recorded.' : 'Approval is still required.'}</li>
          <li>Activation: {app.status === 'active' ? 'The registry is active.' : progress.activation?.current ? progress.activation.state : 'A current operator activation step is still required.'}</li>
          {progress.phase === 'active' && <>
            <li>Who can enter: {app.admission === 'grant_required'
              ? 'Each person needs a current entry grant.'
              : 'The app accepts signed-in people, within its sign-up setting below.'}</li>
            <li>Sign-in at the app: this registry does not check the callback or the app’s session.</li>
          </>}
        </ol>
        {progress.phase === 'domain_required' && <a className="text-link" href="#domain-verification">Go to domain verification</a>}
        {progress.canManageEntry && <p><Link className="button button-secondary" href={`/apps/manage/${app.id}/grants`}>Manage entry grants</Link></p>}
        {progress.keysToReplace > 0 && <p className="context-alert" role="alert"><strong>Replace this app’s key.</strong> The person who added it no longer manages the app. <Link className="text-link" href={`/apps/manage/${app.id}/keys`}>Open keys</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/insights`}>See how many people use this app</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/agents`}>Services and agents of others that use this app</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/connection`}>Check this app’s connection</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/keys`}>Manage this app’s keys</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/notices`}>Tell this app when access changes</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/support`}>Set a support contact</Link></p>}
        {progress.phase === 'active' && <p><Link className="text-link" href={`/apps/manage/${app.id}/companies`}>Give this app to a company’s staff</Link></p>}
      </> : <p className="context-alert" role="alert">Current progress could not be confirmed, or the request changed. Refresh before relying on a previous approval.</p>}
      {app.status !== 'cancelled' && <p><Link className="button button-secondary" href={`/apps/manage/${app.id}/listing`}>Description and public listing</Link></p>}
      <p><a className="text-link" href={`/apps/manage/${app.id}`}>Refresh progress</a></p>
      {progress?.phase === 'active' && <details className="information-details">
        <summary>How to check sign-in at the app</summary>
        <ol>
          <li>Start at the app’s own sign-in page with a test account that can enter.</li>
          <li>After sign-in, confirm you return to the intended page as the expected person.</li>
          <li>Reload a protected page and confirm the app gives this person only the permissions it assigned.</li>
        </ol>
        <p>If the return fails, check the callback and the app’s session before attempting activation again.</p>
      </details>}
      <details className="information-details"><summary>What this progress means</summary><p>These are stored registry facts. The operator rechecks DNS and IAM at activation. Active registration does not prove that app sign-in or local permissions work.</p></details>
    </SurfaceCard>
    {app.platform === 'wordpress' && app.status !== 'cancelled' && <SurfaceCard title="Put this in the WordPress plugin">
      <p>In WordPress, open Settings, then AccessLobby, and enter these in step 2. You can save them now; sign-in starts when this app is active.</p>
      <dl><DataRow label="Client ID" mono>{app.clientId}</DataRow>
        <DataRow label="AccessLobby service">{pluginService(issuer()) ?? 'Other addresses'}</DataRow></dl>
      <p><Link className="text-link" href="/developers/wordpress">WordPress guide</Link></p>
    </SurfaceCard>}
    <SignupCard appId={app.id} detail={signup} noticeKey={query.signup} />
    <OwnerCard appId={app.id} appName={app.name} state={ownerState} noticeKey={query.transfer} />
    <section className="context-grid" aria-label="Application request details">
      <SurfaceCard title="Current request"><dl>
        <DataRow label="Application ID" mono>{app.id}</DataRow><DataRow label="Client ID" mono>{app.clientId}</DataRow>
        <DataRow label="State">{ownerApplicationState(app.status)}</DataRow>
        <DataRow label="Recorded review">{app.reviewDecision === 'approved' ? 'Approved record; see current progress above' : app.reviewDecision === 'rejected' ? 'Rejected record' : 'No matching recorded decision'}</DataRow>
        <DataRow label="Domain proof">{app.originVerifiedAt ? 'Previously checked; rechecked at activation' : 'Verification required'}</DataRow>
      </dl></SurfaceCard>
      <section id="domain-verification"><SurfaceCard title="Domain verification">
        <p>Add this TXT record for the callback host:</p>
        <p><code>{app.originVerificationHost}</code></p><p><code>{app.originVerificationValue}</code></p>
        {app.status === 'requested' ? <ActionForm action="/apps/action" method="post"><input type="hidden" name="applicationId" value={app.id} />
          <button className="button button-secondary" name="intent" value="verify" type="submit">Verify DNS record</button>
        </ActionForm> : app.status === 'cancelled' ? <p>Resubmit this request before verifying DNS.</p> : app.status === 'active' ? <p>To move this app, <Link className="text-link" href={`/apps/manage/${app.id}/change`}>ask for a new address</Link>.</p> : <p>A suspended app cannot be changed. Contact support.</p>}
      </SurfaceCard></section>
    </section>
    {editable ? <SurfaceCard title="Edit inactive request">
      <p>Changes need new domain verification and approval.</p>
      <ActionForm className="context-form" action="/apps/action" method="post" pendingLabel="Saving request changes…">
        {hidden}<input type="hidden" name="intent" value="edit" />
        <label htmlFor="lifecycle-name">Application name</label><input id="lifecycle-name" name="name" required minLength={2} maxLength={120} defaultValue={app.name} />
        <label htmlFor="lifecycle-platform">Platform</label><select id="lifecycle-platform" name="platform" defaultValue={app.platform}><option value="web">Web application</option><option value="wordpress">WordPress</option></select>
        <label htmlFor="lifecycle-callback">Exact callback URL</label><input id="lifecycle-callback" name="redirectUri" type="url" required defaultValue={app.redirectUri} />
        <label htmlFor="lifecycle-logout">Exact logout return URL</label><input id="lifecycle-logout" name="logoutUri" type="url" required defaultValue={app.logoutUri} />
        <label htmlFor="lifecycle-backchannel">Backchannel logout URL (optional)</label><input id="lifecycle-backchannel" name="backchannelLogoutUri" type="url" defaultValue={app.backchannelLogoutUri ?? ''} />
        <p>Use exact HTTPS URLs. WordPress callback and logout actions must share one wp-login.php path.</p>
        <label htmlFor="lifecycle-visibility">Visibility</label><select id="lifecycle-visibility" name="visibility" defaultValue={app.visibility}><option value="discoverable">Discoverable</option><option value="hidden">Hidden</option></select>
        <label htmlFor="lifecycle-admission">Entry policy</label><select id="lifecycle-admission" name="admission" defaultValue={app.admission}><option value="grant_required">Requires a grant</option><option value="authenticated_open">Open to authenticated people</option></select>
        <label htmlFor="lifecycle-reference">Change reference</label><input id="lifecycle-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="lifecycle-reference-help" />
        <small id="lifecycle-reference-help">Issue/change reference. No credentials or personal data.</small>
        <button className="button button-primary" type="submit" data-confirm="Save these request changes? Current domain proof and review will be invalidated.">Save request changes</button>
      </ActionForm>
    </SurfaceCard> : <SurfaceCard title="Managed application">{app.status === 'active' ? <p><Link className="button button-secondary" href={`/apps/manage/${app.id}/change`}>Change address or entry rule</Link></p>
      : <p>A suspended app cannot be changed. Contact support.</p>}
      <dl><DataRow label="Callback URL"><code>{app.redirectUri}</code></DataRow><DataRow label="Logout return URL"><code>{app.logoutUri}</code></DataRow></dl>
    </SurfaceCard>}
    {editable && <SurfaceCard title={app.status === 'cancelled' ? 'Resubmit request' : 'Cancel request'}>
      <p>{app.status === 'cancelled' ? 'Needs new domain verification and review. Up to ten requests can be pending.' : 'Frees a pending-request slot. Application IDs, review history and local app accounts are kept.'}</p>
      <ActionForm className="context-form" action="/apps/action" method="post" pendingLabel="Recording request action…">
        {hidden}<input type="hidden" name="intent" value={app.status === 'cancelled' ? 'resubmit' : 'cancel'} />
        <label htmlFor="lifecycle-state-reference">Action reference</label><input id="lifecycle-state-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} />
        <button className={`button ${app.status === 'cancelled' ? 'button-primary' : 'button-danger'}`} type="submit"
          data-confirm={app.status === 'cancelled' ? 'Resubmit this application for fresh proof and review?' : 'Cancel this inactive request? Its identity and history will be retained.'}>{app.status === 'cancelled' ? 'Resubmit for review' : 'Cancel request'}</button>
      </ActionForm>
    </SurfaceCard>}
    <details className="information-details"><summary>About request changes</summary><p>The client ID stays reserved. Saving changes clears domain proof and review; changing the callback host creates a new TXT value. Changes do not activate the app.</p></details>
  </AppShell>;
}
