import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { organizationChoiceStatus, parseWorkApps, workAppsPath, workNotices, type WorkApp, type WorkRequest } from '@/lib/organization-sharing';
import { outsideAppsEnabled, sharingAppId } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Outside apps we use', robots: { index: false, follow: false } };

function Offer({ app, action }: { app: WorkApp; action: string }) {
  const field = `workspace-${app.installationId}`;
  return <><p>{app.company} offers this app to your organization{app.offerEndsAt && <>, until <LocalTime value={app.offerEndsAt} /></>}. Accepting shares nothing by itself.</p>
    <ActionForm action={action} method="post" className="context-form" pendingLabel="Saving…">
      <input type="hidden" name="installationId" value={app.installationId} /><input type="hidden" name="revision" value={app.revision} />
      <label htmlFor={field}>Your workspace’s name in the app</label>
      <input id={field} name="workspace" required minLength={4} maxLength={100} pattern="[A-Za-z0-9._\/\-]{4,100}" autoCapitalize="none" spellCheck={false} aria-describedby={`${field}-help`} />
      <small id={`${field}-help`}>{app.company} gives you this. The app uses it to recognize your organization.</small>
      <div className="context-actions"><button className="button button-primary" type="submit" name="choice" value="accept">Accept the app</button>
        <button className="button button-secondary" type="submit" name="choice" value="decline" formNoValidate>Decline</button></div>
    </ActionForm></>;
}

/** The words come from AccessLobby's API and are shown exactly: they are what the record keeps. */
function Ask({ app, ask, action }: { app: WorkApp; ask: WorkRequest; action: string }) {
  const status = organizationChoiceStatus(ask.choice), decided = ask.choice === 'allowed';
  return <div><StatusBadge tone={status.tone}>{status.label}</StatusBadge><p>{status.detail}</p>
    <div className="permission-wording">{ask.wording.split('\n').map(line => <p key={line}>{line}</p>)}</div>
    {!app.companyChecked && !decided && <p>You cannot allow this now: the company’s yearly check is not complete.</p>}
    <ActionForm action={action} method="post" className="context-form" pendingLabel="Saving…">
      <input type="hidden" name="applicationId" value={app.applicationId} /><input type="hidden" name="purposeCode" value={ask.purposeCode} />
      <input type="hidden" name="requestId" value={ask.requestId} /><input type="hidden" name="wordingHash" value={ask.wordingHash} />
      {decided ? <button className="button button-danger" type="submit" name="choice" value="withdrawn" data-confirm={`Stop ${app.app} receiving work details? Its members’ sign-ins end.`}>Stop sharing work details with {app.app}</button> :
        app.companyChecked && <div className="permission-choices"><button className="button button-secondary" type="submit" name="choice" value="allowed">Allow</button>
          <button className="button button-secondary" type="submit" name="choice" value="refused">Don’t allow</button></div>}
    </ActionForm></div>;
}

export default async function WorkAppsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  if (!outsideAppsEnabled()) notFound();
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!sharingAppId(id)) notFound();
  const returnTo = workAppsPath(id), action = `${returnTo}/action`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ReturnType<typeof parseWorkApps> = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/organizations/${id}/outside-apps`); status = response.status;
    if (response.ok) data = parseWorkApps(await response.json(), id);
  } catch { /* An outage must not read as "no apps". */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(workNotices, query.notice) ? workNotices[query.notice]! : null;
  return <AppShell active="contexts" title="Outside apps we use" description={`${data ? `${data.organization.name}. ` : ''}Decide which outside apps may ask your members to share work details.`}
    actions={<Link className="button button-secondary button-compact" href={`/organizations/${id}`}>Back to the organization</Link>}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!data ? <AvailabilityPanel title="Your organization’s apps could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> :
      !data.applications.length ? <AvailabilityPanel title="No outside apps yet" description="To use one, give its company your organization’s AccessLobby ID. Its offer then appears here." /> :
        <div className="company-sections">{data.applications.map(app => <SurfaceCard title={app.app} eyebrow={app.company} key={app.installationId}>
          {app.privacyNoticeUrl && <p><a className="text-link" href={app.privacyNoticeUrl} target="_blank" rel="noopener noreferrer">Read {app.company}’s privacy notice (opens a new tab)</a></p>}
          {app.state === 'offered' ? <Offer app={app} action={action} /> : <>
            {app.requests.length ? app.requests.map(ask => <Ask key={ask.requestId} app={app} ask={ask} action={action} />) : <p>It asks for no work details.</p>}
            <ActionForm action={action} method="post" className="context-form" pendingLabel="Removing…" confirmMessage={`Remove ${app.app} from your organization? It receives no more work details. Members can still use it for themselves if the app allows that.`}>
              <input type="hidden" name="installationId" value={app.installationId} /><input type="hidden" name="revision" value={app.revision} />
              <button className="button button-secondary" type="submit" name="choice" value="end">Remove {app.app}</button>
            </ActionForm></>}
        </SurfaceCard>)}</div>}
  </AppShell>;
}
