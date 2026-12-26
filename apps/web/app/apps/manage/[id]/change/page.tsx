import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { admissionLabels, applicationChangeNotices, applicationChangeProblems, applicationChangeSuccesses, changedSettings, parseApplicationChange,
  type ApplicationChange, type ApplicationChangeView } from '@/lib/application-changes';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Change address or entry rule', robots: { index: false, follow: false } };

const people = (count: number) => count === 1 ? '1 person' : `${count} people`;
const states: Record<ApplicationChange['status'], { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  requested: { label: 'Waiting for review', tone: 'neutral' }, approved: { label: 'Approved', tone: 'success' }, switching: { label: 'Switching', tone: 'neutral' },
  done: { label: 'In use', tone: 'success' }, declined: { label: 'Declined', tone: 'warning' }, withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

function Changes({ change }: { change: ApplicationChange }) {
  return <dl>{changedSettings(change).map(item => <DataRow key={item.label} label={item.label}>
    <span className="setting-change"><span><small>Now</small> <span>{item.from}</span></span><span><small>New</small> <strong>{item.to}</strong></span></span></DataRow>)}</dl>;
}

/** The open request, with the one thing its owner can do next. */
function OpenChange({ data, change, action }: { data: ApplicationChangeView; change: ApplicationChange; action: string }) {
  const toProve = change.status === 'requested' && change.proof && !change.proof.checkedAt, unusable = change.problem === 'application_changed';
  const shared = <><input type="hidden" name="changeId" value={change.id} /><input type="hidden" name="expectedRevision" value={change.revision} /></>;
  const state = toProve ? { label: 'Prove the new address', tone: 'warning' as const } : change.problem && change.status !== 'requested' ? { label: 'Not switched', tone: 'warning' as const } : states[change.status];
  const record = change.proof && <dl><DataRow label="Name" mono>{change.proof.host}</DataRow><DataRow label="TXT value" mono>{change.proof.value}</DataRow></dl>;
  return <section className="context-grid connection-columns" aria-label="Your request">
    <SurfaceCard title="What happens next"><div className="change-steps">
      <p><StatusBadge tone={state.tone}>{state.label}</StatusBadge></p>
      {change.problem && <p className="context-alert" role="alert">{applicationChangeProblems[change.problem]}</p>}
      {unusable ? null : toProve ? <>
        <p>Show that you control the new address. Add this TXT record where you manage the domain:</p>
        {record}
        <ActionForm action={action} method="post" pendingLabel="Looking for the record…">
          <input type="hidden" name="intent" value="prove" />{shared}
          <button className="button button-primary" type="submit">Check the record</button>
        </ActionForm>
      </> : change.status === 'requested' ? <p>An AccessLobby operator reviews your request. {change.proof ? 'After approval, you choose when to switch.' : 'The new rule starts as soon as they approve it.'}</p>
      : change.status === 'approved' ? <>
        <p>Get your app ready at the new address, then switch. From that moment, sign-in returns people to the new address only.</p>
        <ActionForm action={action} method="post" pendingLabel="Starting the switch…">
          <input type="hidden" name="intent" value="switch" />{shared}
          <button className="button button-primary" type="submit"
            data-confirm={`Switch ${data.application.name} now? Sign-in stops working at the present address, usually within a minute.`}>Switch to the new address</button>
        </ActionForm>
        <details className="information-details"><summary>Keep the DNS record</summary><p>We look for it once more when you switch.</p>{record}</details>
      </> : <p>This usually takes under a minute. <Link className="text-link" href={action.replace(/\/action$/, '')}>Check again</Link></p>}
      {change.status !== 'switching' && <ActionForm action={action} method="post" pendingLabel="Withdrawing…">
        <input type="hidden" name="intent" value="withdraw" />{shared}
        <button className="button button-secondary" type="submit" data-confirm={`Withdraw this request? ${data.application.name} keeps its present settings.`}>Withdraw request</button>
      </ActionForm>}
    </div></SurfaceCard>
    <SurfaceCard title="What you asked for">
      <Changes change={change} />
      <dl><DataRow label="Why">{change.note}</DataRow><DataRow label="Asked"><LocalTime value={change.requestedAt} /></DataRow>
        {change.reviewNote && <DataRow label="Reviewer’s message">{change.reviewNote}</DataRow>}</dl>
      <p>Your app works with its present settings until the change is in use.</p>
    </SurfaceCard>
  </section>;
}

/** CHG-001. States: unavailable, app not active, no request, address to prove, in review, approved, switching, held up, ended. */
export default async function ApplicationChangePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/change`, action = `${returnTo}/action`, title = 'Change address or entry rule';
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationChangeView | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/change`); status = response.status;
    if (response.ok) data = parseApplicationChange(await response.json(), id);
  } catch { /* Never show an unavailable request as none. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(applicationChangeNotices, query.notice) ? query.notice : null, success = applicationChangeSuccesses.includes(notice ?? '');
  const message = notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{applicationChangeNotices[notice]}</p>;
  if (!data) return <AppShell active="apps" title={title} description="Your app keeps working as before." actions={back}>{message}
    <AvailabilityPanel title="The settings could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const { change, current } = data, open = change && !change.closedAt;
  const changes = change ? changedSettings(change) : [];
  return <AppShell active="apps" title={title} description={data.application.name} actions={back}>
    {message}
    {open ? <OpenChange data={data} change={change} action={action} /> : <div className="change-stack">
      {change && <SurfaceCard title="Your last request">
        <p><StatusBadge tone={states[change.status].tone}>{states[change.status].label}</StatusBadge> <LocalTime value={change.closedAt!} /></p>
        {change.status === 'declined' && change.reviewNote && <p><strong>The reviewer’s reason:</strong> {change.reviewNote}</p>}
        <p>{change.status === 'done' ? 'Now in use' : 'Not changed'}: {changes.map(item => item.label).join(', ')}.</p>
      </SurfaceCard>}
      {data.canChange ? <SurfaceCard title="Ask for a change">
        <p>Your app keeps its present settings until the change is approved.</p>
        <ActionForm className="context-form" action={action} method="post" pendingLabel="Sending request…">
          <input type="hidden" name="intent" value="request" /><input type="hidden" name="expectedConfigurationHash" value={data.application.configurationHash} />
          <fieldset className="choice-group"><legend>Who can enter</legend>
            <label><input type="radio" name="admission" value="authenticated_open" defaultChecked={current.admission === 'authenticated_open'} required />{admissionLabels.authenticated_open}</label>
            <label><input type="radio" name="admission" value="grant_required" defaultChecked={current.admission === 'grant_required'} required />{admissionLabels.grant_required}</label>
            {current.admission === 'authenticated_open' && data.peopleWithoutGrant > 0 && <small>{people(data.peopleWithoutGrant)} who entered before {data.peopleWithoutGrant === 1 ? 'has' : 'have'} no
              access of their own yet and would be kept out. <Link className="text-link" href={`${app}/grants`}>Give access first</Link></small>}
          </fieldset>
          <label htmlFor="change-callback">Callback URL</label>
          <input id="change-callback" name="redirectUri" type="url" inputMode="url" required maxLength={2048} defaultValue={current.redirectUri} autoCapitalize="none" spellCheck={false} aria-describedby="change-address-help" />
          <label htmlFor="change-logout">Logout return URL</label>
          <input id="change-logout" name="logoutUri" type="url" inputMode="url" required maxLength={2048} defaultValue={current.logoutUri} autoCapitalize="none" spellCheck={false} aria-describedby="change-address-help" />
          <label htmlFor="change-backchannel">Backchannel logout URL (optional)</label>
          <input id="change-backchannel" name="backchannelLogoutUri" type="url" inputMode="url" maxLength={2048} defaultValue={current.backchannelLogoutUri ?? ''} autoCapitalize="none" spellCheck={false} aria-describedby="change-address-help" />
          <small id="change-address-help">{data.application.platform === 'wordpress' ? 'The callback and logout addresses must use the same wp-login.php page. ' : 'All addresses must be on the same site. '}If you change one, you prove the domain with a DNS record.</small>
          <label htmlFor="change-note">Why do you need this?</label>
          <textarea id="change-note" className="plain-text" name="note" required minLength={10} maxLength={500} rows={3} aria-describedby="change-note-help" />
          <small id="change-note-help">The reviewer reads this. Leave out passwords and personal details.</small>
          <button className="button button-primary" type="submit">Send for review</button>
        </ActionForm>
      </SurfaceCard> : <SurfaceCard title="Changing this app"><p>Only an active app can be changed here.</p></SurfaceCard>}
    </div>}
    <details className="information-details"><summary>How a change works</summary>
      <ol className="key-steps">
        <li>You ask. For a new address, you also prove the domain.</li>
        <li>An operator who does not manage your app reviews it.</li>
        <li>A new entry rule starts at approval. A new address starts when you switch, so your app can move at the same moment.</li>
      </ol>
      <p>Your client ID, keys and the people who use your app stay the same.</p>
    </details>
  </AppShell>;
}
