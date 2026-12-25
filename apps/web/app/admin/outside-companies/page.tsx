import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { appMissing, companyReviewNotices, companyReviewPath, needLabel, parseCompanyQueue, type OutsideApp } from '@/lib/company-checks';
import { outsideAppsEnabled } from '@/lib/sharing-permissions';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Outside companies · Operator console' };

function Decide({ kind, id, name, blocked }: { kind: 'company' | 'request'; id: string; name: string; blocked: string | null }) {
  return <details className="information-details"><summary>Decide</summary>
    <ActionForm className="context-form" method="post" action={`${companyReviewPath}/action`} pendingLabel="Saving…">
      <input type="hidden" name="kind" value={kind} /><input type="hidden" name="id" value={id} />
      <label htmlFor={`reference-${id}`}>Change reference</label>
      <input id={`reference-${id}`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} placeholder="ticket:123" />
      <div className="context-actions">
        <button className="button button-primary" type="submit" name="decision" value="approved" disabled={blocked !== null} data-confirm={`Approve ${name}?`}>Approve</button>
        <button className="button button-secondary" type="submit" name="decision" value="rejected" data-confirm={`Refuse ${name}? The company can send a new version.`}>Do not approve</button>
      </div>
      {blocked && <small>{blocked}</small>}
    </ActionForm>
  </details>;
}

const appSteps = {
  offered: { label: 'Not accepted', tone: 'neutral', text: 'Accept it only if people outside AccessLobby’s own apps will use it. The company then sends its details and what the app asks for.' },
  accepted: { label: 'Accepted, closed', tone: 'neutral', text: 'Nobody can sign in to it yet.' },
  active: { label: 'Open', tone: 'success', text: 'People can sign in once they allow it. To close it, suspend it.' },
} as const;

function AppStep({ app, may }: { app: OutsideApp; may: { review: boolean; activate: boolean } }) {
  const step = appSteps[app.state], record = `/admin/applications/${app.id}`;
  const form = (decision: 'accept' | 'return' | 'activate', label: string, confirm: string, blocked: string | null) => <details className="information-details"><summary>{label}</summary>
    <ActionForm className="context-form" method="post" action={`${companyReviewPath}/action`} pendingLabel="Saving…">
      <input type="hidden" name="kind" value="app" /><input type="hidden" name="id" value={app.id} /><input type="hidden" name="version" value={app.version} />
      <label htmlFor={`reference-${decision}-${app.id}`}>Change reference</label>
      <input id={`reference-${decision}-${app.id}`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} placeholder="ticket:123" />
      <button className={`button ${decision === 'return' ? 'button-secondary' : 'button-primary'}`} type="submit" name="decision" value={decision} disabled={blocked !== null} data-confirm={confirm}>{label}</button>
      {blocked && <small>{blocked}</small>}
    </ActionForm></details>;
  return <li><strong>{app.name}</strong> <StatusBadge tone={step.tone}>{step.label}</StatusBadge>
    <p>{app.organization.name}. {step.text}</p>
    {app.state !== 'offered' && !!app.missing.length && <p>{app.state === 'active' ? 'Receives nothing now. Missing: ' : 'Still missing: '}{app.missing.map(part => appMissing[part]).join(', ')}.</p>}
    <Link className="text-link" href={app.state === 'active' ? `${record}/suspension` : record}>{app.state === 'active' ? `Suspend ${app.name}` : `See ${app.name}’s record`}</Link>
    {app.state === 'offered' && may.review && form('accept', 'Accept as an outside app', `Accept ${app.name} as an outside app? It stays closed until it is opened.`, app.reviewed ? null : 'Approve the app’s own review first, on its record.')}
    {app.state === 'accepted' && may.activate && form('activate', 'Open this app', `Open ${app.name} to people outside?`, app.missing.length ? 'It cannot open while something is missing.' : null)}
    {app.state === 'accepted' && may.review && form('return', 'Give it back to the company', `Give ${app.name} back? The company can then change it.`, null)}
  </li>;
}

export default async function OutsideCompanies({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  if (!outsideAppsEnabled()) notFound();
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={companyReviewPath} context={context} />;
  const query = await searchParams, data = await getAdminData('/v1/admin/company-checks', parseCompanyQueue), canReview = context.access.capabilities.reviewApplications;
  const notice = typeof query.notice === 'string' && Object.hasOwn(companyReviewNotices, query.notice) ? companyReviewNotices[query.notice]! : null;
  const organization = (item: { id: string; name: string }) => <Link className="text-link" href={`/admin/organizations/${item.id}`}>{item.name}</Link>;
  return <AdminFrame active="outside" title="Outside companies" description="Companies waiting for a check, what their apps want to ask people, and the apps themselves.">
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!canReview && <p>Deciding on companies and requests needs an application reviewer grant.</p>}
    {!data ? <AvailabilityPanel title="The waiting list could not be checked" description="Try loading this page again." action={<RetryButton />} /> :
      !data.checks.length && !data.requests.length ? <AvailabilityPanel title="Nothing waiting" description="Details and requests from outside companies appear here." /> :
        <section className="context-grid" aria-label="Waiting for a decision">
          {data.checks.map(item => <SurfaceCard key={item.id} title={item.legalName} eyebrow="Company"><dl className="admin-detail">
            <DataRow label="Organization">{organization(item.organization)}</DataRow>
            <DataRow label="Website">{item.website} · {item.websiteProven ? 'proven' : 'not proven'}</DataRow>
            <DataRow label="Privacy notice"><a className="text-link" href={item.privacyNoticeUrl} rel="noreferrer">{item.privacyNoticeUrl}</a></DataRow>
            <DataRow label="Privacy contact">{item.privacyContact}</DataRow><DataRow label="Sent"><AdminDate value={item.submittedAt} /></DataRow></dl>
            <p>Check that the legal name is real, and that the privacy notice names this company.</p>
            {canReview && <Decide kind="company" id={item.id} name={item.legalName} blocked={item.websiteProven ? null : 'It cannot be approved until one of its apps proves the website.'} />}</SurfaceCard>)}
          {data.requests.map(item => <SurfaceCard key={item.id} title={item.application.name} eyebrow="What an app asks for"><p>{item.purpose}</p><dl className="admin-detail">
            <DataRow label="Organization">{organization(item.organization)}</DataRow><DataRow label="Purpose code" mono>{item.purposeCode}</DataRow><DataRow label="Version">{item.version}</DataRow>
            <DataRow label="Name">{needLabel[item.name]}</DataRow><DataRow label="Email address">{needLabel[item.email]}</DataRow><DataRow label="Work details">{needLabel[item.work]}</DataRow>
            {item.neededReason && <DataRow label="Why it is needed">{item.neededReason}</DataRow>}
            <DataRow label="Company check">{item.companyChecked ? 'Complete' : 'Not complete: people are not asked yet'}</DataRow></dl>
            {canReview && <Decide kind="request" id={item.id} name={`what ${item.application.name} asks for`} blocked={null} />}</SurfaceCard>)}
        </section>}
    {!!data?.apps.length && <SurfaceCard title="Apps of organizations"><p>Every app for people outside needs AccessLobby’s approval first.</p>
      <ul className="context-list">{data.apps.map(app => <AppStep key={app.id} app={app} may={{ review: canReview, activate: context.access.capabilities.activateApplications === true }} />)}</ul></SurfaceCard>}
    {!!data?.overdue.length && <SurfaceCard title="Late deletions"><p>These companies have not confirmed deleting details of people who stopped sharing. Contact them. If they do not answer, suspend their apps.</p>
      <ul className="context-list">{data.overdue.map(item => <li key={item.organization.id}>{organization(item.organization)}<p>{item.waiting} late, the oldest since <AdminDate value={item.oldestDeleteBy} /></p></li>)}</ul></SurfaceCard>}
    {!!data?.ending.length && <SurfaceCard title="Yearly checks that end soon"><p>These companies have not sent their details again. Their apps receive nothing after the day shown.</p>
      <ul className="context-list">{data.ending.map(item => <li key={item.organization.id}>{organization(item.organization)}<p>Ends <AdminDate value={item.confirmBy} /></p></li>)}</ul></SurfaceCard>}
    {data?.truncated && <p>Showing the first 50 of each. Decide these to see more.</p>}
  </AdminFrame>;
}
