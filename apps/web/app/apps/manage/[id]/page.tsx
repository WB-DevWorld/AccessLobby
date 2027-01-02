import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { LocalTime } from '@/components/local-time';
import { isPublicRegistrationEnabled } from '@/lib/features';
import { AccountAccessState, ArrowLink, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationSignupNotices, effectiveSignup, signupChangeEffect, parseApplicationSignupDetail, type ApplicationSignupDetail } from '@/lib/application-signup';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { organizationChoiceLabel, sharedNames } from '@/lib/organization-facts';
import { applicationLifecycleNotices, lifecycleUuid, ownerApplicationState, type OwnerApplication, parseApplicationLifecycle } from '@/lib/application-lifecycle';
import { ownerProgressCopy, parseOwnerApplicationProgress, type OwnerApplicationProgress } from '@/lib/owner-application-progress';
import { applicationTransferNotices, parseApplicationTransferState, type ApplicationTransferState } from '@/lib/application-transfers';
import { parseApplicationMoveState, type ApplicationMoveState } from '@/lib/application-moves';
import { MoveDetails, MoveExplainer, MoveNotice } from '@/components/application-moves';
import { issuer } from '@/lib/oidc';
import { accountLoginHref } from '@/lib/auth-return';
import { pluginService } from '@/lib/wordpress-plugin';
import { reviewReasons, type ReviewReason } from '@/lib/review-reasons';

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
    {/* Before the app is on nobody can sign up, so this is a choice for later and never a warning. */}
    {app.status === 'requested' && <p>This app is not on yet. Choose now whether new people may join once it is.</p>}
    <p>{state.detail}</p>
    <dl>
      <DataRow label="People on record">{detail.members === 1 ? '1 person' : `${detail.members} people`} so far. Counts everyone who has entered or been given access, also if they no longer use the app.</DataRow>
      {app.signup.changedAt && <DataRow label="Last changed"><LocalTime value={app.signup.changedAt} /> by {app.signup.changedAs === 'operator' ? 'an AccessLobby administrator' : 'the app owner'}</DataRow>}
    </dl>
    {detail.canChange ? <ActionForm className="context-form" action={`/apps/manage/${app.id}/signup/action`} method="post"
      pendingLabel={open ? 'Closing sign-up…' : 'Opening sign-up…'}>
      <input type="hidden" name="intent" value="change-signup" /><input type="hidden" name="expectedVersion" value={app.signup.version} />
      <input type="hidden" name="open" value={open ? 'false' : 'true'} />
      <button className={`button ${app.status !== 'active' ? 'button-secondary' : open ? 'button-danger' : 'button-primary'}`} type="submit"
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
      {state.eligibleOrganizations.length === 0 ? <p>To hand it to a company, first join or <Link className="text-link" href="/contexts#create-organization">create an organization</Link>.</p> :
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

/** OWN-005: an organization's app moves to another organization or to a
 * person. States: unavailable, personal app (not shown), outside app, not an
 * owner, move open, last move, nothing to choose, and the form. */
function MoveCard({ appId, appName, state, noticeKey }: { appId: string; appName: string; state: ApplicationMoveState | null; noticeKey?: string }) {
  if (state && !state.ownedByOrganization && !state.move && !noticeKey) return null;
  const page = `/apps/manage/${appId}`;
  const sharedPeople = new Set(state?.choices.people.map(p => p.name).filter((n, i, all) => n && all.indexOf(n) !== i));
  return <section id="move"><SurfaceCard title="Move this app">
    <MoveNotice noticeKey={noticeKey} />
    {!state ? <p className="context-alert" role="alert">Moves could not be checked. <a className="text-link" href={`${page}#move`}>Try again</a></p>
    : state.move ? <MoveDetails move={state.move} returnTo={page} recentSignIn={state.recentSignIn} />
    : state.whyNot === 'outside_app' ? <p>This app comes from an outside company that shares it with yours, so it can’t move from here.</p>
    : state.whyNot === 'owners_only' ? <p>Only an owner of the company can move its app to another company or to a person.</p>
    : state.whyNot === 'application_cancelled' ? <p>Resubmit this request before moving it.</p>
    : state.whyNot === 'switched_off' ? <p>Moving an app to another company or to a person is not switched on here yet.</p>
    : !state.canStart ? null
    : !state.recentSignIn ? <>
      <p>You can move {appName} to another company you belong to, or give it to a member of this company. To start, sign in again first. This stops someone who finds your screen unlocked.</p>
      <a className="button button-primary" href={accountLoginHref(page, true)}>Sign in again</a>
    </> : state.choices.organizations.length + state.choices.people.length === 0 ? <p>There is nobody to move it to yet: you belong to no other company, and the company has no other members.</p>
    : <ActionForm className="context-form" action={`${page}/move/action`} method="post" pendingLabel="Starting the move…">
      <label htmlFor="move-to">Move {appName} to</label>
      <select id="move-to" name="to" required defaultValue="">
        <option value="" disabled>Choose where it goes</option>
        {state.choices.organizations.length > 0 && <optgroup label="Another company you belong to">
          {state.choices.organizations.map(org => <option key={org.id} value={`organization:${org.id}`}>{organizationChoiceLabel(org, sharedNames(state.choices.organizations))}</option>)}
        </optgroup>}
        {state.choices.people.length > 0 && <optgroup label="A member of this company, as their own app">
          {state.choices.people.map(person => <option key={person.personId} value={`person:${person.personId}`}>
            {person.name ? (sharedPeople.has(person.name) ? `${person.name} (${person.personId.slice(0, 8)})` : person.name) : `Member ${person.personId.slice(0, 8)}`}</option>)}
        </optgroup>}
      </select>
      <p>Nothing changes yet. The other side accepts, a second owner agrees if the company has one, and then the app waits {state.waitingDays} days before it moves.</p>
      <button className="button button-secondary" type="submit" data-confirm={`Start moving ${appName}? Nothing changes until everyone agrees and ${state.waitingDays} days have passed. Any owner can cancel until then.`}>Start the move</button>
    </ActionForm>}
    {state?.lastMove && !state.move && <><h3>Last move</h3><MoveDetails move={state.lastMove} returnTo={page} recentSignIn={state.recentSignIn} /></>}
    {state && <MoveExplainer waitingDays={state.waitingDays} agreementDays={state.agreementDays} />}
  </SurfaceCard></section>;
}

const moreLinks = [['insights', 'See how many people use this app'], ['connection', 'Check this app’s connection'], ['keys', 'Manage this app’s keys'],
  ['notices', 'Tell this app when access changes'], ['support', 'Set a support contact'], ['companies', 'Give this app to a company’s staff'],
  ['agents', 'Services and agents of others that use this app']] as const;

/** REV-001: why, and the way on. Decisions from before 31 December 2026 hold no reason. */
function ReviewAnswer({ reason }: { reason: ReviewReason | null }) {
  const words = reason && reviewReasons[reason];
  return <div className="context-alert" role="note"><p><strong>{words ? words.owner : 'This decision was recorded without a reason.'}</strong></p>
    <p>{words ? words.next : 'Contact support to learn what to change.'}</p></div>;
}

/** The way from a request to a working app, in the owner's words. Only recorded facts make a step "done". */
function connectionSteps(app: OwnerApplication, progress: OwnerApplicationProgress) {
  const active = app.status === 'active', { review } = progress;
  return [
    { title: 'Ask to connect your app', done: app.status !== 'cancelled', detail: app.status === 'cancelled' ? 'You cancelled this request.' : 'AccessLobby has your request.' },
    { title: 'Prove your web address', done: active || progress.recordedProof.matchesCurrentCallback,
      detail: active || progress.recordedProof.matchesCurrentCallback ? 'The address is yours.' : 'Add one record where you manage your domain name.' },
    { title: 'AccessLobby reviews the app', done: active || progress.approvalCurrent, detail: active || progress.approvalCurrent ? 'Approved.'
      : review?.recordedDecision === 'approved' ? 'It was approved before, but the request changed since. It needs a new review.'
      : review?.recordedDecision === 'rejected' ? 'Not approved. The reason is above.' : 'A person looks at each app. You need to do nothing.' },
    { title: 'AccessLobby switches it on', done: active, detail: active ? 'Your app is on.' : 'This follows the review. You need to do nothing.' },
    { title: 'Try it and let people in', done: false, detail: !active ? 'Sign in to your app once before you invite others.' : app.admission === 'grant_required'
      ? 'Sign in to your app once. Each person needs an entry from you first.' : 'Sign in to your app once. Anyone with an AccessLobby account can enter, within the sign-up setting below.' },
  ];
}

export default async function ApplicationRequest({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; signup?: string; transfer?: string; move?: string }>;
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
  const legalRead = getLegalLinks();
  const [progressRead, signupRead, ownerRead, moveRead] = [settle(`/v1/applications/${id}/progress`), settle(`/v1/applications/${id}/signup`),
    settle(`/v1/applications/${id}/transfer`), settle(`/v1/applications/${id}/move`)];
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
  let moveState: ApplicationMoveState | null = null;
  try {
    const checked = await moveRead;
    if (!(checked instanceof Response)) throw checked;
    if (checked.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
    if (checked.ok) moveState = parseApplicationMoveState(await checked.json(), app.id);
  } catch (error) {
    if (error instanceof Error && error.message === 'signed_out') return <AccountAccessState result={{ state: 'signed-out' }} {...{ returnTo: `/apps/manage/${id}` }} />;
  }
  const legal = await legalRead;
  const editable = ['requested', 'cancelled'].includes(app.status) && app.trustClass === 'unreviewed';
  const query = await searchParams;
  const noticeKey = query.notice;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(applicationLifecycleNotices, noticeKey) ? applicationLifecycleNotices[noticeKey] : null;
  const hidden = <><input type="hidden" name="applicationId" value={app.id} /><input type="hidden" name="expectedConfigurationHash" value={app.configurationHash} /></>;
  return <AppShell active="apps" title={app.name} description={editable ? 'Connect your app in a few steps.' : 'Your registered app connection.'}
    actions={<Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link>}>
    {notice && <p className="context-alert" role={['edited', 'cancelled', 'resubmitted', 'unchanged'].includes(noticeKey ?? '') ? 'status' : 'alert'}>{notice}</p>}
    <SurfaceCard title="Connection progress">
      {progress ? <>
        <p role="status"><strong>{ownerProgressCopy[progress.phase].title}</strong></p><p>{ownerProgressCopy[progress.phase].description}</p>
        {progress.phase === 'review_rejected' && <ReviewAnswer reason={progress.review?.reason ?? null} />}
        {ownerProgressCopy[progress.phase].support && <p><SupportContact legal={legal} fallback={<Link className="text-link" href="/help#support">How to reach support</Link>} />. Name your app’s client ID: <code>{app.clientId}</code>.</p>}
        <ol className="step-list">{connectionSteps(app, progress).map((step, index, all) => {
          const state = step.done ? 'done' : all.findIndex(item => !item.done) === index ? 'next' : 'later';
          return <li key={step.title} data-state={state}><span className="step-mark" aria-hidden="true">{step.done ? '✓' : index + 1}</span>
            <div><strong>{step.title}</strong> <small>{state === 'done' ? 'Done' : state === 'next' ? 'Next' : 'Later'}</small><p>{step.detail}</p></div></li>;
        })}</ol>
        {progress.phase === 'domain_required' && <a className="button button-primary" href="#domain-verification">Prove your web address</a>}
        {progress.canManageEntry && <p><Link className="button button-primary" href={`/apps/manage/${app.id}/grants`}>Choose who can enter</Link></p>}
        {progress.keysToReplace > 0 && <p className="context-alert" role="alert"><strong>Replace this app’s key.</strong> The person who added it no longer manages the app. <Link className="text-link" href={`/apps/manage/${app.id}/keys`}>Open keys</Link></p>}
      </> : <p className="context-alert" role="alert">Current progress could not be confirmed, or the request changed. Refresh before relying on a previous approval.</p>}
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
      <details className="information-details"><summary>What these steps mean</summary><p>They show what AccessLobby has on record. Your web address is checked once more when the app is switched on. “Done” does not prove that sign-in inside your app works, so try it yourself.</p></details>
    </SurfaceCard>
    {app.status !== 'cancelled' && <SurfaceCard title="More for this app"><div className="action-list">
      <ArrowLink href={`/apps/manage/${app.id}/listing`}>Description and public listing</ArrowLink>
      {progress?.phase === 'active' && moreLinks.map(([page, label]) => <ArrowLink key={page} href={`/apps/manage/${app.id}/${page}`}>{label}</ArrowLink>)}
    </div></SurfaceCard>}
    {app.platform === 'wordpress' && app.status !== 'cancelled' && <SurfaceCard title="Put this in the WordPress plugin">
      <p>In WordPress, open Settings, then AccessLobby, and enter these in step 2. You can save them now; sign-in starts when this app is active.</p>
      <dl><DataRow label="Client ID" mono>{app.clientId}</DataRow>
        <DataRow label="AccessLobby service">{pluginService(issuer()) ?? 'Other addresses'}</DataRow></dl>
      <p><Link className="text-link" href="/developers/wordpress">WordPress guide</Link></p>
    </SurfaceCard>}
    <SignupCard appId={app.id} detail={signup} noticeKey={query.signup} />
    <OwnerCard appId={app.id} appName={app.name} state={ownerState} noticeKey={query.transfer} />
    {ownerState?.owner.kind !== 'person' && <MoveCard appId={app.id} appName={app.name} state={moveState} noticeKey={query.move} />}
    <section className="context-grid" aria-label="Application request details">
      <SurfaceCard title="Details for support"><dl>
        <DataRow label="Application ID" mono>{app.id}</DataRow><DataRow label="Client ID" mono>{app.clientId}</DataRow>
        <DataRow label="State">{ownerApplicationState(app.status)}</DataRow>
        <DataRow label="Review">{app.reviewDecision === 'approved' ? 'Approved' : app.reviewDecision === 'rejected' ? 'Not approved' : 'Not reviewed yet'}</DataRow>
        <DataRow label="Web address">{app.originVerifiedAt ? 'Checked before; checked again when the app is switched on' : 'Not proven yet'}</DataRow>
      </dl></SurfaceCard>
      <section id="domain-verification"><SurfaceCard title="Prove your web address">
        <p>Add this TXT record where you manage your domain name. It shows that the address is yours.</p>
        <p><code>{app.originVerificationHost}</code></p><p><code>{app.originVerificationValue}</code></p>
        {app.status === 'requested' ? <ActionForm action="/apps/action" method="post"><input type="hidden" name="applicationId" value={app.id} />
          <button className="button button-secondary" name="intent" value="verify" type="submit">Verify DNS record</button>
        </ActionForm> : app.status === 'cancelled' ? <p>Send this request again before checking the record.</p> : app.status === 'active' ? <p>To move this app, <Link className="text-link" href={`/apps/manage/${app.id}/change`}>ask for a new address</Link>.</p> : <p>A suspended app cannot be changed. <Link className="text-link" href="/help#support">Contact support</Link>.</p>}
      </SurfaceCard></section>
    </section>
    {editable ? <SurfaceCard title="Change this request">
      <p>After a change you prove the web address again, and AccessLobby reviews the app again.</p>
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
        <input type="hidden" name="reference" value="owner-change" />
        <button className="button button-primary" type="submit" data-confirm="Save these changes? You will prove the web address again, and the app needs a new review.">Save request changes</button>
      </ActionForm>
    </SurfaceCard> : <SurfaceCard title="Managed application">{app.status === 'active' ? <p><Link className="button button-secondary" href={`/apps/manage/${app.id}/change`}>Change address or entry rule</Link></p>
      : <p>A suspended app cannot be changed. <Link className="text-link" href="/help#support">Contact support</Link>.</p>}
      <dl><DataRow label="Callback URL"><code>{app.redirectUri}</code></DataRow><DataRow label="Logout return URL"><code>{app.logoutUri}</code></DataRow></dl>
    </SurfaceCard>}
    {editable && <SurfaceCard title={app.status === 'cancelled' ? 'Resubmit request' : 'Cancel request'}>
      <p>{app.status === 'cancelled' ? 'You prove the web address again and AccessLobby reviews the app again. Up to ten requests can wait at once.' : 'Use this when you no longer want to connect the app. You can send the request again later.'}</p>
      <ActionForm className="context-form" action="/apps/action" method="post" pendingLabel="Recording request action…">
        {hidden}<input type="hidden" name="intent" value={app.status === 'cancelled' ? 'resubmit' : 'cancel'} />
        <input type="hidden" name="reference" value={app.status === 'cancelled' ? 'owner-resubmit' : 'owner-cancel'} />
        <button className={`button ${app.status === 'cancelled' ? 'button-primary' : 'button-danger'}`} type="submit"
          data-confirm={app.status === 'cancelled' ? 'Send this request again?' : 'Cancel this request? Its ID and history are kept.'}>{app.status === 'cancelled' ? 'Resubmit for review' : 'Cancel request'}</button>
      </ActionForm>
    </SurfaceCard>}
    <details className="information-details"><summary>About request changes</summary><p>The client ID stays yours. If you change the web address you get a new TXT record. A change never switches the app on.</p></details>
  </AppShell>;
}
