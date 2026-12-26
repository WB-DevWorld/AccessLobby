import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberIdField, MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { companyAccessNotices, loadCompanyApps } from '@/lib/company-access';
import { loadMemberJobs, loadParticipants, type MemberJobs, type Participant } from '@/lib/company-governance';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Jobs, guests and suppliers', robots: { index: false, follow: false } };
const successNotices = ['job_set', 'job_cleared', 'participation_set', 'participation_cleared'];

/** JOB-001: each member's job drives the job rules of every app. */
function Jobs({ org, action, data: { asOf, jobs }, person }: { org: string; action: string; data: MemberJobs; person: string | null }) {
  return <SurfaceCard title="Jobs" id="jobs">
    <p>Each app’s job rules give people what their job needs. Changing or clearing a job ends what the old one gave.</p>
    {jobs.length === 0 ? <p>No jobs set yet.</p> :
      <ul className="plain-list">{jobs.map(item => <li key={item.personId}><MemberName organizationId={org} id={item.personId} /> · <strong>{item.job}</strong> · since <LocalTime value={item.since} /></li>)}</ul>}
    <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving job…">
      <input type="hidden" name="intent" value="job" /><input type="hidden" name="seenAt" value={asOf} />
      <label htmlFor="job-person">Person</label>
      <MemberIdField organizationId={org} id="job-person" defaultValue={person ?? undefined} />
      <label htmlFor="job-name">Job</label>
      <input id="job-name" name="job" maxLength={60} aria-describedby="job-help" defaultValue={person ? jobs.find(item => item.personId === person)?.job : undefined} />
      <small id="job-help">For example “Sales”. Leave empty to clear their job.</small>
      <button className="button button-primary" type="submit">Save job</button>
    </ActionForm>
  </SurfaceCard>;
}

/** GUEST-001: guests and suppliers always have a sponsor and an end date. */
function Guests({ org, action, self, participants, person }: { org: string; action: string; self: string; participants: Participant[]; person: string | null }) {
  return <SurfaceCard title="Guests and suppliers" id="guests">
    <p>Guests and suppliers are members with an end date and a sponsor who answers for them. At the end date, their access to every app stops.</p>
    {participants.length === 0 ? <p>No guests or suppliers.</p> :
      <ul className="context-list">{participants.map(item => <li key={item.personId}>
        <div><MemberName organizationId={org} id={item.personId} /> · {item.kind === 'supplier' ? <>Supplier from <strong>{item.supplierName}</strong></> : 'Guest'}{' '}
          {item.ended ? <StatusBadge tone="neutral">Ended</StatusBadge> : <StatusBadge tone="warning">Until <LocalTime value={item.endsAt} /></StatusBadge>}<br />
          Sponsor <MemberName organizationId={org} id={item.sponsorPersonId} />{item.sponsorPersonId === self ? ' · You' : ''}</div>
        <ActionForm action={action} method="post" pendingLabel="Saving…">
          <input type="hidden" name="intent" value="participation" /><input type="hidden" name="personId" value={item.personId} />
          <input type="hidden" name="kind" value="member" />
          <button className="button button-secondary" type="submit" data-confirm="Make them an ordinary member, with no end date?">Make ordinary member</button>
        </ActionForm>
      </li>)}</ul>}
    <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">
      <input type="hidden" name="intent" value="participation" />
      <label htmlFor="guest-person">Member</label>
      <MemberIdField organizationId={org} id="guest-person" defaultValue={person ?? undefined} />
      <fieldset className="choice-group">
        <legend>They are</legend>
        <label><input type="radio" name="kind" value="guest" defaultChecked /> A guest</label>
        <label><input type="radio" name="kind" value="supplier" /> From a supplier</label>
      </fieldset>
      <label htmlFor="guest-supplier">Supplier name (suppliers only)</label>
      <input id="guest-supplier" name="supplierName" maxLength={100} />
      <label htmlFor="guest-sponsor">Sponsor</label>
      <MemberIdField organizationId={org} id="guest-sponsor" name="sponsorPersonId" defaultValue={self} />
      <small>An owner or administrator other than the person. Yours is filled in.</small>
      <label htmlFor="guest-ends">Access ends on</label>
      <input id="guest-ends" name="endsOn" type="date" required aria-describedby="guest-ends-help" />
      <small id="guest-ends-help">Up to a year from today. You can extend it later.</small>
      <button className="button button-primary" type="submit">Save</button>
    </ActionForm>
  </SurfaceCard>;
}

export default async function PeoplePage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = workspacePath(id)!, page = `${path}/apps/people`, action = `${page}/action`;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const [apps, jobs, participants] = await Promise.all([loadCompanyApps(id, identityApi), loadMemberJobs(id, identityApi), loadParticipants(id, identityApi)]);
  if ([apps, jobs, participants].some(result => result.state === 'signed-out')) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  const back = <Link className="button button-secondary button-compact" href={`${path}/apps`}>All apps</Link>;
  if (apps.state === 'unavailable' || jobs.state === 'unavailable' || participants.state === 'unavailable') {
    return <AppShell active="contexts" title="Jobs, guests and suppliers" description="Who does what, and who is here for a while." actions={back}>
      <AvailabilityPanel title="People could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />
    </AppShell>;
  }
  if (apps.state !== 'ready' || !apps.data.canManage || jobs.state !== 'ready' || participants.state !== 'ready') {
    return <AppShell active="contexts" title="Jobs, guests and suppliers" description="Who does what, and who is here for a while." actions={back}>
      <AvailabilityPanel title="You cannot manage people here" description="Only the organization’s owners and administrators set jobs, guests and suppliers." />
    </AppShell>;
  }
  const query = await searchParams;
  const key = typeof query.notice === 'string' && Object.hasOwn(companyAccessNotices, query.notice) ? query.notice : null;
  const success = key !== null && successNotices.includes(key);
  // Opened from a member row: that person is filled in.
  const person = typeof query.person === 'string' && workspaceUuid(query.person) ? query.person.toLowerCase() : null;
  return <AppShell active="contexts" title={`${apps.data.organizationName}: jobs, guests and suppliers`}
    description="Jobs decide what people get in each app. Guests and suppliers have an end date." personStatus={identity.person.status} actions={back}>
    {key && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{companyAccessNotices[key]}</p>}
    <section className="context-grid">
      <Jobs org={id} action={action} data={jobs.data} person={person} />
      <Guests org={id} action={action} self={identity.person.id} participants={participants.data} person={person} />
    </section>
  </AppShell>;
}
