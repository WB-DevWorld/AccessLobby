import Link from 'next/link';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { automationNotices } from '@/lib/platform-governance-action';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { activationErrors, activationStatus, automationSummary, parseActivationJobs, type ActivationAutomation } from '@/lib/activation-model';
import { activationQueueApiPath, activationQueueHref, activationRetryLabel, parseActivationQueueQuery } from '@/lib/activation-queue';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';
export const dynamic='force-dynamic';
export const metadata={...adminMetadata,title:'Activation jobs · Operator console'};
export default async function ActivationJobs({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const context=await getAdminContext();if(context.state!=='ready')return <AdminAccessState returnTo={'/admin/activations'} context={context}/>;
  const {notice:noticeKey,...source}=await searchParams;
  const notice=typeof noticeKey==='string'&&Object.hasOwn(automationNotices,noticeKey)?noticeKey:null;
  const query=parseActivationQueueQuery(Object.fromEntries(Object.entries(source).filter(([,value])=>value!==undefined)));
  const data=query?await getAdminData(activationQueueApiPath(query),value=>parseActivationJobs(value,query)):null;
  const filtered=query&&(query.status!==undefined||query.applicationId!==undefined);
  return <AdminFrame active="activations" title="Activation jobs" description="Track application activation requests.">
    {notice&&<div className="context-alert" role={['automation_on','automation_off','unchanged'].includes(notice)?'status':'alert'}>
      <p>{automationNotices[notice]}</p>{notice==='operator_step_up_required'&&<OperatorVerificationAction/>}</div>}
    {data?.automation&&<AutomaticActivation automation={data.automation} canManage={context.access.capabilities.activateApplications===true}/>}
    <form className="context-form admin-search" method="get" action="/admin/activations" role="search" aria-label="Filter activation jobs">
      <label htmlFor="activation-status">Job state</label><select id="activation-status" name="status" defaultValue={query?.status??''}>
        <option value="">All states</option>{(['queued','running','succeeded','failed'] as const).map(status=><option key={status} value={status}>{activationStatus(status)}</option>)}
      </select>
      <label htmlFor="activation-application">Application ID</label><input id="activation-application" name="applicationId" maxLength={36}
        defaultValue={query?.applicationId??''} autoCapitalize="none" spellCheck={false}/>
      <div className="context-actions"><button className="button button-primary" type="submit">Apply filters</button><Link className="button button-secondary" href="/admin/activations">Clear filters</Link></div>
    </form>
    {!query?<InvalidAdminQuery/>:!data?<AvailabilityPanel title="Activation jobs could not be loaded" description="Try again when the operator service is available." action={<RetryButton/>}/>:<>
      {filtered&&<p className="hero-note">Filters applied. Read a job before deciding whether to retry.</p>}
      {!data.jobs.length?<p>{filtered?'No activation jobs match these filters.':'No activation jobs have been requested.'}</p>:<AdminTable label="Activation jobs"><thead><tr><th scope="col">Application</th><th scope="col">Job state</th><th scope="col">Attempt</th><th scope="col">Updated</th><th scope="col">Next step</th><th scope="col">Details</th></tr></thead>
        <tbody>{data.jobs.map(job=><tr key={job.id}><td><Link href={`/admin/applications/${job.applicationId}`}>{job.applicationName}</Link><br/><code>{job.clientId}</code></td><td>{activationStatus(job.status)}</td><td>{job.attempt} of {job.maxAttempts}</td><td><AdminDate value={job.updatedAt}/></td><td>{job.status==='failed'?<><p>{job.lastError&&Object.hasOwn(activationErrors,job.lastError)?activationErrors[job.lastError]:'A private operator must inspect the current job.'}</p><small>{activationRetryLabel(job)}</small></>:'Open the current job for details.'}</td><td><Link href={`/admin/activations/${job.id}`}>View activation</Link></td></tr>)}</tbody></AdminTable>}
      <div className="context-actions" role="group" aria-label="Activation results pagination">{data.nextCursor&&<Link className="button button-secondary" href={activationQueueHref(query,data.nextCursor)}>Next page</Link>}<Link className="text-link" href={activationQueueHref(query)}>First page</Link></div>
    </>}
    <details className="information-details"><summary>About activation jobs</summary><p>Queuing does not activate an app by itself. When automatic activation is on, the private activation worker picks up each queued job and runs the same checks as before: current approval, domain proof and exact connection settings. Only then is the app’s sign-in client created and the app marked active. A failed job shows why and, when it is safe, a retry.</p></details>
  </AdminFrame>;
}

/** ADR 034: the switch and the worker's last report, above the queue. */
function AutomaticActivation({automation,canManage}:{automation:ActivationAutomation;canManage:boolean}){
  const summary=automationSummary(automation);
  return <section aria-labelledby="automation-heading">
    <h2 id="automation-heading">Automatic activation</h2>
    <dl className="admin-detail">
      <div><dt>Status</dt><dd><StatusBadge tone={summary.tone}>{summary.label}</StatusBadge><p>{summary.detail}</p></dd></div>
      <div><dt>Worker last checked</dt><dd>{automation.worker.seenAt?<AdminDate value={automation.worker.seenAt}/>:'Never'}</dd></div>
      {automation.worker.hourlyLimit!==null&&<div><dt>Jobs in the last hour</dt><dd>{automation.worker.runsLastHour} of {automation.worker.hourlyLimit} allowed</dd></div>}
      {automation.changedAt&&<div><dt>Switch last changed</dt><dd><AdminDate value={automation.changedAt}/>{automation.reference&&<> · {automation.reference}</>}</dd></div>}
    </dl>
    {canManage?<ActionForm className="context-form" action="/admin/activations/automation" method="post" pendingLabel="Saving automatic activation…">
      <input type="hidden" name="intent" value="change-automation"/><input type="hidden" name="expectedVersion" value={automation.version}/>
      <input type="hidden" name="enabled" value={automation.enabled?'false':'true'}/>
      <label htmlFor="automation-reference">Change reference</label>
      <input id="automation-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="automation-help"/>
      <small id="automation-help">{automation.enabled?'Turning off takes effect before the next job starts. A job already running finishes.':'Turning on needs a fresh second sign-in step.'}</small>
      <div className="context-actions">{automation.enabled
        ?<button className="button button-danger" type="submit" data-confirm="Turn off automatic activation? Queued jobs will wait.">Turn off automatic activation</button>
        :<button className="button button-primary" type="submit" data-confirm="Turn on automatic activation? Queued jobs will start running.">Turn on automatic activation</button>}</div>
    </ActionForm>:<p>Only an application operator can turn automatic activation on or off.</p>}
  </section>;
}
