import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberIdField, MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { OrganizationTabs } from '@/components/organization-tabs';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { capabilities, capabilityLabels, companyAccessNotices, loadCompanyApps, sourceLabels, type CompanyAppsPage,
  type CompanyInstallation } from '@/lib/company-access';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Organization apps', robots: { index: false, follow: false } };
const requestLabels = { requested: 'Waiting for a decision', approved: 'Approved', declined: 'Declined', cancelled: 'Withdrawn', expired: 'Expired' };
const successNotices = ['confirmed', 'declined_offer', 'requested', 'request_cancelled', 'lent', 'lend_ended'];

/** INST-001: an app's publisher offered it to this organization; owners and administrators confirm or decline. */
function Offers({ path, offers }: { path: string; offers: CompanyInstallation[] }) {
  if (!offers.length) return null;
  return <section id="offers"><SurfaceCard title="Apps offered to this organization">
    <p>Confirming adds the app for this organization. Nobody gets access until an owner or administrator gives it to them.</p>
    <ul className="context-list">{offers.map(item => <li key={item.id}>
      <div><strong>{item.applicationName}</strong> · from {item.publisherName}<br />Offer ends <LocalTime value={item.expiresAt!} /></div>
      <ActionForm className="context-form" action={`${path}/apps/action`} method="post" pendingLabel="Confirming…">
        <input type="hidden" name="intent" value="accept" /><input type="hidden" name="installationId" value={item.id} />
        <input type="hidden" name="revision" value={item.revision} />
        <label htmlFor={`workspace-${item.id}`}>Your workspace reference in {item.applicationName}</label>
        <input id={`workspace-${item.id}`} name="workspaceBindingRef" required minLength={4} maxLength={100} pattern="[A-Za-z0-9._/\-]{4,100}"
          aria-describedby={`workspace-help-${item.id}`} />
        <small id={`workspace-help-${item.id}`}>The app’s team gives you this. It links this organization to your workspace in their app. Letters, numbers, dots, dashes and slashes.</small>
        <button className="button button-primary" type="submit">Confirm app</button>
      </ActionForm>
      <ActionForm action={`${path}/apps/action`} method="post" pendingLabel="Declining…">
        <input type="hidden" name="intent" value="decline" /><input type="hidden" name="installationId" value={item.id} />
        <input type="hidden" name="revision" value={item.revision} />
        <button className="button button-secondary" type="submit" data-confirm={`Decline ${item.applicationName}? It won’t be added.`}>Decline</button>
      </ActionForm>
    </li>)}</ul>
  </SurfaceCard></section>;
}

function MyAccessCard({ data }: { data: CompanyAppsPage }) {
  const confirmed = data.installations.filter(item => item.state === 'confirmed');
  return <SurfaceCard title="Your access" id="mine">
    {confirmed.length === 0 ? <p>{data.organizationName} has no apps yet. When an owner adds one, it appears here.</p> :
      <ul className="context-list">{confirmed.map(item => {
        const mine = data.myAccess.filter(access => access.installationId === item.id);
        return <li key={item.id}>
          <div><strong>{item.applicationName}</strong>{data.canManage && <> · <Link className="text-link" href={`${workspacePath(data.organizationId)}/apps/${item.id}`}>Manage access</Link></>}</div>
          {mine.length === 0 ? <p>You have no access in this app yet. You can ask for it below.</p> :
            <ul className="plain-list">{mine.map(access => <li key={`${access.capability}-${access.sourceKind}`}>
              <strong>{capabilityLabels[access.capability]}</strong> · {sourceLabels[access.sourceKind]} · until <LocalTime value={access.expiresAt} />
            </li>)}</ul>}
        </li>;
      })}</ul>}
  </SurfaceCard>;
}

function AskCard({ data, path }: { data: CompanyAppsPage; path: string }) {
  const confirmed = data.installations.filter(item => item.state === 'confirmed');
  if (!confirmed.length) return null;
  const names = new Map(confirmed.map(item => [item.id, item.applicationName]));
  return <SurfaceCard title="Ask for access" id="ask">
    <p>Your request goes to {data.organizationName}’s owners and administrators. Someone other than you decides. Requests stay open for 14 days.</p>
    <ActionForm className="context-form" action={`${path}/apps/action`} method="post" pendingLabel="Sending request…">
      <input type="hidden" name="intent" value="request" />
      <label htmlFor="ask-app">App</label>
      <select id="ask-app" name="installationId" required defaultValue={confirmed.length === 1 ? confirmed[0]!.id : ''}>
        {confirmed.length > 1 && <option value="" disabled>Choose an app</option>}
        {confirmed.map(item => <option key={item.id} value={item.id}>{item.applicationName}</option>)}
      </select>
      <label htmlFor="ask-capability">What you need</label>
      <select id="ask-capability" name="capability" required defaultValue="">
        <option value="" disabled>Choose one</option>
        {capabilities.map(capability => <option key={capability} value={capability}>{capabilityLabels[capability]}</option>)}
      </select>
      <label htmlFor="ask-reason">Why you need it</label>
      <input id="ask-reason" name="reason" required minLength={3} maxLength={500} aria-describedby="ask-reason-help" />
      <small id="ask-reason-help">A few words, for example “Covering the spring catalogue”.</small>
      <label htmlFor="ask-days">For how many days</label>
      <input id="ask-days" name="days" type="number" inputMode="numeric" required min={1} max={400} defaultValue={30} />
      <button className="button button-primary" type="submit">Send request</button>
    </ActionForm>
    {data.myRequests.length > 0 && <>
      <h3>Your requests</h3>
      <ul className="context-list">{data.myRequests.map(item => <li key={item.id}>
        <div><strong>{capabilityLabels[item.capability]}</strong> in {names.get(item.installationId) ?? 'an app no longer here'} · {item.days} days<br />
          <StatusBadge tone={item.state === 'approved' ? 'success' : item.state === 'requested' ? 'warning' : 'neutral'}>{requestLabels[item.state]}</StatusBadge></div>
        <p>Asked <LocalTime value={item.requestedAt} />{item.decidedAt && <> · Decided <LocalTime value={item.decidedAt} /></>}</p>
        {item.note && <p>Note: {item.note}</p>}
        {item.state === 'requested' && <ActionForm action={`${path}/apps/action`} method="post" pendingLabel="Withdrawing…">
          <input type="hidden" name="intent" value="cancel" /><input type="hidden" name="installationId" value={item.installationId} />
          <input type="hidden" name="requestId" value={item.id} />
          <button className="button button-secondary" type="submit">Withdraw request</button>
        </ActionForm>}
      </li>)}</ul>
    </>}
  </SurfaceCard>;
}

/** DLG-001: lend something you have to a colleague for up to 30 days. Never what was lent to you. */
function LendCard({ data, path }: { data: CompanyAppsPage; path: string }) {
  const names = new Map(data.installations.map(item => [item.id, item.applicationName]));
  const own = data.myAccess.filter(item => item.sourceKind !== 'delegated');
  if (!own.length && !data.myDelegations.length) return null;
  const apps = [...new Set(own.map(item => item.installationId))];
  const given = data.myDelegations.filter(item => item.direction === 'given'), received = data.myDelegations.filter(item => item.direction === 'received');
  return <SurfaceCard title="Lend to a colleague" id="lend">
    <p>Covering for someone? Lend what you have, for up to 30 days. It ends early if you lose it yourself, and they can’t pass it on.</p>
    {own.length > 0 && <ActionForm className="context-form" action={`${path}/apps/action`} method="post" pendingLabel="Lending…">
      <input type="hidden" name="intent" value="lend" />
      <label htmlFor="lend-app">App</label>
      <select id="lend-app" name="installationId" required defaultValue={apps.length === 1 ? apps[0] : ''}>
        {apps.length > 1 && <option value="" disabled>Choose an app</option>}
        {apps.map(item => <option key={item} value={item}>{names.get(item) ?? 'App'}</option>)}
      </select>
      <label htmlFor="lend-capability">What to lend</label>
      <select id="lend-capability" name="capability" required defaultValue="">
        <option value="" disabled>Choose one</option>
        {[...new Set(own.map(item => item.capability))].map(capability => <option key={capability} value={capability}>{capabilityLabels[capability]}</option>)}
      </select>
      <label htmlFor="lend-person">Colleague</label>
      <MemberIdField organizationId={data.organizationId} id="lend-person" />
      <label htmlFor="lend-start">Starting (optional)</label>
      <input id="lend-start" name="startsOn" type="date" aria-describedby="lend-start-help" />
      <small id="lend-start-help">Leave empty to start now. You can plan up to 90 days ahead, for example before your leave.</small>
      <label htmlFor="lend-days">For how many days</label>
      <input id="lend-days" name="days" type="number" inputMode="numeric" required min={1} max={30} defaultValue={7} />
      <button className="button button-primary" type="submit">Lend</button>
    </ActionForm>}
    {given.length > 0 && <><h3>You are lending</h3>
      <ul className="context-list">{given.map(item => <li key={item.id}>
        <div><strong>{capabilityLabels[item.capability]}</strong> in {names.get(item.installationId) ?? 'an app'} to <MemberName organizationId={data.organizationId} id={item.otherPersonId} /><br />
          <LocalTime value={item.startsAt} /> to <LocalTime value={item.endsAt} /></div>
        <ActionForm action={`${path}/apps/action`} method="post" pendingLabel="Ending…">
          <input type="hidden" name="intent" value="end-lend" /><input type="hidden" name="installationId" value={item.installationId} />
          <input type="hidden" name="delegationId" value={item.id} />
          <button className="button button-secondary" type="submit" data-confirm="End this now? They lose it straight away.">End now</button>
        </ActionForm>
      </li>)}</ul></>}
    {received.length > 0 && <><h3>Lent to you</h3>
      <ul className="plain-list">{received.map(item => <li key={item.id}>
        <strong>{capabilityLabels[item.capability]}</strong> in {names.get(item.installationId) ?? 'an app'} from <MemberName organizationId={data.organizationId} id={item.otherPersonId} /> · <LocalTime value={item.startsAt} /> to <LocalTime value={item.endsAt} />
      </li>)}</ul></>}
  </SurfaceCard>;
}

export default async function OrganizationAppsPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = workspacePath(id)!, page = `${path}/apps`;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const result = await loadCompanyApps(id, identityApi);
  if (result.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  if (result.state !== 'ready') return <AppShell active="contexts" title="Organization apps" description="Apps this organization uses, and your access in them.">
    {result.state === 'not-found'
      ? <AvailabilityPanel title="You cannot open this organization" description="You are not a member of it now, or it no longer exists." />
      : <AvailabilityPanel title="Apps could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />}
    <Link className="text-link" href="/contexts">Personal & organizations</Link>
  </AppShell>;
  const data = result.data, query = await searchParams;
  const key = typeof query.notice === 'string' && Object.hasOwn(companyAccessNotices, query.notice) ? query.notice : null;
  const success = key !== null && successNotices.includes(key);
  return <AppShell active="contexts" title={`${data.organizationName} apps`}
    description={data.canManage ? 'Apps this organization uses: add them, and decide who can do what in each.' : 'Apps this organization uses, and what you can do in each.'}
    personStatus={identity.person.status} actions={<>{data.canManage && <Link className="button button-secondary button-compact" href={`${path}/apps/report`}>Who has access</Link>}
      {data.canManage && <Link className="button button-secondary button-compact" href={`${path}/apps/people`}>Jobs, guests and suppliers</Link>}</>}>
    <OrganizationTabs id={id} active="apps" />
    {key && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{companyAccessNotices[key]}</p>}
    {data.canManage && <Offers path={path} offers={data.installations.filter(item => item.state === 'offered')} />}
    <section className="context-grid">
      <MyAccessCard data={data} />
      <AskCard data={data} path={path} />
      <LendCard data={data} path={path} />
    </section>
    <details className="information-details"><summary>How access to apps works</summary>
      <p>Belonging to {data.organizationName} does not by itself let you do anything in its apps. Owners and administrators give each person what they need, for a set time, directly or through a group.</p>
      <p>When you leave the organization, all of it ends at once, and each app is told.</p>
    </details>
  </AppShell>;
}
