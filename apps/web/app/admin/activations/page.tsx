import Link from 'next/link';
import { AvailabilityPanel } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { activationErrors, activationStatus, parseActivationJobs } from '@/lib/activation-model';
import { activationQueueApiPath, activationQueueHref, activationRetryLabel, parseActivationQueueQuery } from '@/lib/activation-queue';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';
export const dynamic='force-dynamic';
export const metadata={...adminMetadata,title:'Activation jobs · Operator console'};
export default async function ActivationJobs({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const context=await getAdminContext();if(context.state!=='ready')return <AdminAccessState returnTo={'/admin/activations'} context={context}/>;
  const source=await searchParams;
  const query=parseActivationQueueQuery(Object.fromEntries(Object.entries(source).filter(([,value])=>value!==undefined)));
  const data=query?await getAdminData(activationQueueApiPath(query),value=>parseActivationJobs(value,query)):null;
  const filtered=query&&(query.status!==undefined||query.applicationId!==undefined);
  return <AdminFrame active="activations" title="Activation jobs" description="Track application activation requests.">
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
    <details className="information-details"><summary>About activation jobs</summary><p>Queuing does not activate an app. Current approval, domain proof and connection settings must pass private checks first.</p></details>
  </AdminFrame>;
}
