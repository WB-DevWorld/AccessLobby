import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { capabilities, capabilityLabels, companyAccessNotices, loadCompanyApps, loadInstallationAccess, type AssignmentGroup } from '@/lib/company-access';
import { loadJobRules, type JobRule } from '@/lib/company-governance';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Job rules', robots: { index: false, follow: false } };
const successNotices = ['rule_added', 'rule_retired', 'rule_renewed', 'rule_nothing_to_renew'];

/** JOB-001: a job gets a group and what that group can do, for a set number of days. */
function Rules({ action, rules, groups }: { action: string; rules: JobRule[]; groups: AssignmentGroup[] }) {
  const names = new Map(groups.map(group => [group.id, group.label]));
  return <SurfaceCard title="Rules" id="rules">
    {rules.length === 0 ? <p>No rules yet. Without rules, people get access only when someone gives it or approves a request.</p> :
      <ul className="context-list">{rules.map(rule => <li key={rule.id}>
        <div><strong>{rule.job}</strong> → {names.get(rule.groupId) ?? 'a group'}<br />
          {rule.capabilities.map(item => capabilityLabels[item]).join(', ')} · {rule.days} days · {rule.members} {rule.members === 1 ? 'person has' : 'people have'} this job
          <br />{rule.renews ? 'Renews by itself a week before it ends, while the job still matches.' : 'Ends after its days unless someone renews it.'}
          {rule.endingSoon > 0 && rule.firstEnd && <><br /><strong>{rule.endingSoon} {rule.endingSoon === 1 ? 'person’s' : 'people’s'} access ends within two weeks</strong>, the first on <LocalTime value={rule.firstEnd} />.</>}</div>
        {!rule.renews && rule.endingSoon > 0 && <ActionForm action={action} method="post" pendingLabel="Renewing…">
          <input type="hidden" name="intent" value="renew-rule" /><input type="hidden" name="ruleId" value={rule.id} />
          <button className="button button-primary" type="submit">Renew for {rule.days} days</button>
        </ActionForm>}
        <ActionForm action={action} method="post" pendingLabel="Retiring…">
          <input type="hidden" name="intent" value="retire-rule" /><input type="hidden" name="ruleId" value={rule.id} />
          <button className="button button-secondary" type="submit" data-confirm={`Retire the rule for ${rule.job}? What it gave ends now.`}>Retire</button>
        </ActionForm>
      </li>)}</ul>}
  </SurfaceCard>;
}

function AddRule({ action, groups, groupsPage }: { action: string; groups: AssignmentGroup[]; groupsPage: string }) {
  return <SurfaceCard title="Add a rule" id="add">
    {groups.length === 0 ? <p>Rules put people with a job into one of this app’s own groups, not one that follows a branch, department or team. <Link className="text-link" href={groupsPage}>Create a group first</Link>.</p> :
      <ActionForm className="context-form" action={action} method="post" pendingLabel="Adding rule…">
        <input type="hidden" name="intent" value="add-rule" />
        <label htmlFor="rule-job">Job</label>
        <input id="rule-job" name="job" required minLength={2} maxLength={60} aria-describedby="rule-job-help" />
        <small id="rule-job-help">Written the same way as on the Jobs page, for example “Sales”. Capital letters don’t matter.</small>
        <label htmlFor="rule-group">Puts them in</label>
        <select id="rule-group" name="groupId" required defaultValue={groups.length === 1 ? groups[0]!.id : ''}>
          {groups.length > 1 && <option value="" disabled>Choose a group</option>}
          {groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
        </select>
        <fieldset className="choice-group">
          <legend>And gives them</legend>
          {capabilities.map(capability => <label key={capability}><input type="checkbox" name="capability" value={capability} /> {capabilityLabels[capability]}</label>)}
        </fieldset>
        <label htmlFor="rule-days">For how many days</label>
        <input id="rule-days" name="days" type="number" inputMode="numeric" required min={1} max={400} defaultValue={90} />
        <fieldset className="choice-group">
          <legend>When the days run out</legend>
          <label><input type="checkbox" name="renews" value="yes" /> Renew by itself while the person still has the job</label>
        </fieldset>
        <button className="button button-primary" type="submit">Add rule</button>
      </ActionForm>}
  </SurfaceCard>;
}

export default async function JobRulesPage({ params, searchParams }: {
  params: Promise<{ id: string; installationId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source, installationId: installationSource } = await params;
  if (!workspaceUuid(source) || !workspaceUuid(installationSource)) notFound();
  const id = source.toLowerCase(), installationId = installationSource.toLowerCase();
  const path = workspacePath(id)!, app = `${path}/apps/${installationId}`, page = `${app}/rules`, action = `${app}/governance`;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const [apps, access, rules] = await Promise.all([loadCompanyApps(id, identityApi), loadInstallationAccess(installationId, identityApi),
    loadJobRules(installationId, identityApi)]);
  if ([apps, access, rules].some(result => result.state === 'signed-out')) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  const installation = apps.state === 'ready' ? apps.data.installations.find(item => item.id === installationId && item.state === 'confirmed') : undefined;
  const back = <Link className="button button-secondary button-compact" href={app}>App access</Link>;
  if (apps.state !== 'ready' || access.state === 'unavailable' || rules.state === 'unavailable') {
    return <AppShell active="contexts" title="Job rules" description="Access that follows a person’s job." actions={back}>
      <AvailabilityPanel title="Rules could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />
    </AppShell>;
  }
  if (!installation || !apps.data.canManage || access.state !== 'ready' || rules.state !== 'ready') {
    return <AppShell active="contexts" title="Job rules" description="Access that follows a person’s job." actions={back}>
      <AvailabilityPanel title="You cannot manage this app here" description="Only the organization’s owners and administrators manage job rules." />
    </AppShell>;
  }
  const query = await searchParams;
  const key = typeof query.notice === 'string' && Object.hasOwn(companyAccessNotices, query.notice) ? query.notice : null;
  const success = key !== null && successNotices.includes(key);
  return <AppShell active="contexts" title={`${installation.applicationName} job rules`}
    description="When someone is given a job, they get what the job needs here. When the job changes or they leave, it ends." personStatus={identity.person.status} actions={back}>
    {key && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{companyAccessNotices[key]}</p>}
    <p className="hero-note">Each person’s job is set on the Jobs, guests and suppliers page.</p>
    <nav className="context-actions" aria-label="Related"><Link className="button button-secondary button-compact" href={`${path}/apps/people`}>Jobs, guests and suppliers</Link></nav>
    <section className="context-grid">
      <Rules action={action} rules={rules.data} groups={access.data.groups} />
      <AddRule action={action} groups={access.data.groups.filter(group => !group.followsUnit)} groupsPage={`${app}#groups`} />
    </section>
  </AppShell>;
}
