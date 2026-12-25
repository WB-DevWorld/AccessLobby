import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { companyNotices, companyPath, companyStatus, confirmSoon, needLabel, parseCompany, requestLabel, type Company, type CompanyCheck } from '@/lib/company-checks';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { outsideAppsEnabled, sharingAppId } from '@/lib/sharing-permissions';
import { stoppedPath } from '@/lib/sharing-stops';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Apps for people outside', robots: { index: false, follow: false } };

function Details({ check }: { check: CompanyCheck }) {
  return <dl><DataRow label="Legal name">{check.legalName}</DataRow><DataRow label="Website">{check.website}{check.websiteProven ? '' : ' (not proven yet)'}</DataRow>
    <DataRow label="Privacy notice"><a className="text-link" href={check.privacyNoticeUrl} rel="noreferrer">{check.privacyNoticeUrl}</a></DataRow>
    <DataRow label="Privacy contact">{check.privacyContact}</DataRow>
    {check.confirmBy && <DataRow label="Confirm again by"><LocalTime value={check.confirmBy} /></DataRow>}</dl>;
}

function CheckForm({ company, action }: { company: Company; action: string }) {
  const last = company.latest ?? company.approved;
  return <ActionForm action={action} method="post" className="context-form" pendingLabel="Sending…">
    <input type="hidden" name="intent" value="check" /><input type="hidden" name="acceptedTerms" value={company.terms.version} />
    <label htmlFor="legalName">Legal name of the company</label>
    <input id="legalName" name="legalName" required minLength={2} maxLength={200} defaultValue={last?.legalName} autoComplete="organization" />
    <label htmlFor="website">Website</label>
    <input id="website" name="website" required minLength={4} maxLength={253} defaultValue={last?.website} placeholder="shop.example" autoCapitalize="none" spellCheck={false} aria-describedby="website-help" />
    <small id="website-help">One of your apps must prove this website, or an address under it.</small>
    <label htmlFor="privacyNoticeUrl">Address of your privacy notice</label>
    <input id="privacyNoticeUrl" name="privacyNoticeUrl" type="url" required maxLength={500} defaultValue={last?.privacyNoticeUrl} placeholder="https://shop.example/privacy" />
    <label htmlFor="privacyContact">Email address for privacy questions</label>
    <input id="privacyContact" name="privacyContact" type="email" required maxLength={254} defaultValue={last?.privacyContact} />
    <h3>What your company promises</h3>
    <ul>{company.terms.lines.map(line => <li key={line}>{line}</li>)}</ul>
    <button className="button button-primary" type="submit">Accept and send for review</button>
  </ActionForm>;
}

function RequestForm({ app, action }: { app: Company['applications'][number]; action: string }) {
  const field = (name: string) => `${name}-${app.id}`;
  return <details className="information-details"><summary>Ask for something new, or change a request</summary>
    <ActionForm action={action} method="post" className="context-form" pendingLabel="Sending…">
      <input type="hidden" name="intent" value="request" /><input type="hidden" name="applicationId" value={app.id} />
      <label htmlFor={field('purposeCode')}>Short code for the purpose</label>
      <input id={field('purposeCode')} name="purposeCode" required pattern="[a-z][a-z0-9_]{1,39}" maxLength={40} defaultValue={app.requests.length ? undefined : 'sign_in'} autoCapitalize="none" spellCheck={false} aria-describedby={field('code-help')} />
      <small id={field('code-help')}>Small letters, numbers and _. Signing in is always sign_in. Use the same code to send a new version.</small>
      <label htmlFor={field('purpose')}>Purpose, as people will read it</label>
      <input id={field('purpose')} name="purpose" required minLength={10} maxLength={300} />
      {(['name', 'email', 'work'] as const).map(item => <div className="request-item" key={item}><label htmlFor={field(item)}>{{ name: 'Name', email: 'Email address', work: 'Work details (organization and role)' }[item]}</label>
        <select id={field(item)} name={item} defaultValue="none"><option value="none">Do not ask</option><option value="optional">Ask, optional</option><option value="needed">Needed to use the app</option></select></div>)}
      <label htmlFor={field('neededReason')}>Why it is needed (only if you chose “Needed”)</label>
      <input id={field('neededReason')} name="neededReason" minLength={10} maxLength={500} />
      <button className="button button-secondary" type="submit">Send for review</button>
    </ActionForm>
  </details>;
}

export default async function OutsideAppsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  if (!outsideAppsEnabled()) notFound();
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!sharingAppId(id)) notFound();
  const returnTo = companyPath(id), action = `${returnTo}/action`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let company: Company | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/organizations/${id}/company-checks`); status = response.status;
    if (response.ok) company = parseCompany(await response.json(), id);
  } catch { /* An outage must not read as "not started". */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={`/organizations/${id}`}>Back to the organization</Link>;
  const description = 'Your company’s details, and what your apps ask people to share.';
  if (!company) return <AppShell active="contexts" title="Apps for people outside" description={description} actions={back}>
    <AvailabilityPanel title="Your company’s details could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const state = companyStatus(company.state), notice = typeof query.notice === 'string' && Object.hasOwn(companyNotices, query.notice) ? companyNotices[query.notice]! : null;
  const waiting = company.latest?.status === 'requested' ? company.latest : null, soon = confirmSoon(company);
  return <AppShell active="contexts" title="Apps for people outside" description={`${company.organization.name}. ${description}`} actions={back}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    <div className="company-sections"><SurfaceCard title="Your company">
      <StatusBadge tone={state.tone}>{state.label}</StatusBadge><p>{state.detail}</p>
      {soon && <p className="context-alert" role="status">Confirm these details again by <LocalTime value={soon} dateOnly />. After that day your apps receive nothing. A reviewer checks them first, so send them early.</p>}
      {company.approved && <><h3>Approved details</h3><Details check={company.approved} /></>}
      {waiting && <><h3>Waiting for review</h3><Details check={waiting} /></>}
      {!waiting && (company.state === 'complete' ? <details className="information-details" open={soon !== null}><summary>Change or confirm these details</summary>
        <p>The approved details stay in use until a reviewer approves the new ones.</p><CheckForm company={company} action={action} /></details> : <CheckForm company={company} action={action} />)}
    </SurfaceCard>
    <SurfaceCard title="People who stopped sharing">
      <p>{!company.stops.open ? 'Nothing to delete now.' : `${company.stops.open} ${company.stops.open === 1 ? 'deletion' : 'deletions'} to confirm.${company.stops.overdue ? ` ${company.stops.overdue} late.` : ''}`}</p>
      <Link className="text-link" href={stoppedPath(id)}>See who stopped and what to delete</Link>
    </SurfaceCard>
    {!company.applications.length ? <AvailabilityPanel title="No app for people outside yet" description="An app of this organization appears here once AccessLobby accepts it for people outside." /> :
      company.applications.map(app => <SurfaceCard title={`What ${app.name} asks for`} key={app.id}>
        {!app.requests.length ? <p>It asks for nothing yet. People cannot sign in to it until a sign-in request is approved.</p> :
          <ul className="context-list">{app.requests.map(item => <li key={item.id}><strong>{item.purpose}</strong>
            <p>{item.purposeCode}, version {item.version} · Name: {needLabel[item.name].toLowerCase()} · Email address: {needLabel[item.email].toLowerCase()} · Work details: {needLabel[item.work].toLowerCase()} · {requestLabel[item.status]}</p></li>)}</ul>}
        <RequestForm app={app} action={action} />
        {app.requests.some(item => item.work !== 'none') && <details className="information-details"><summary>Offer it to an organization</summary>
          <p>Work details need the organization’s permission first. Ask it for its AccessLobby ID.</p>
          <ActionForm action={action} method="post" className="context-form" pendingLabel="Sending…">
            <input type="hidden" name="intent" value="offer" /><input type="hidden" name="applicationId" value={app.id} />
            <label htmlFor={`customer-${app.id}`}>The organization’s AccessLobby ID</label>
            <input id={`customer-${app.id}`} name="customerOrganizationId" required minLength={36} maxLength={36} autoCapitalize="none" spellCheck={false} />
            <button className="button button-secondary" type="submit">Send the offer</button>
          </ActionForm></details>}
      </SurfaceCard>)}</div>
  </AppShell>;
}
