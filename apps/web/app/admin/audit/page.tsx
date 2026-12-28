import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { AvailabilityPanel } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { parseAdminAudit } from '@/lib/admin-model';
import { auditExportHref, auditListApiPath, auditPageHref, parseAuditFilters, type AuditFilters } from '@/lib/audit-tools';
import { auditActionHistoryHref, auditActionLabel, auditActionLabels, auditTargetLabels,
  operatorActorHistoryHref, operatorRecordHref, operatorTargetHistoryHref } from '@/lib/operator-investigation';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Operator history · Operator console' };

function AuditFiltersForm({ filters }: { filters: AuditFilters }) {
  return <details className="information-details"><summary>Filters</summary>
    <form className="context-form admin-search" method="get" action="/admin/audit" role="search" aria-label="Filter operator history">
      <label htmlFor="audit-action">Action</label><input id="audit-action" name="action" list="audit-action-options" maxLength={100} defaultValue={filters.action ?? ''} autoCapitalize="none" spellCheck={false} />
      <datalist id="audit-action-options">{Object.entries(auditActionLabels).map(([value,label])=><option key={value} value={value} label={label}/>)}</datalist>
      <small>Choose an action or enter its exact recorded code.</small>
      <label htmlFor="audit-actor-name">Name of who did it</label><input id="audit-actor-name" name="actorName" minLength={2} maxLength={80} defaultValue={filters.actorName ?? ''} />
      <label htmlFor="audit-actor">Their AccessLobby ID</label><input id="audit-actor" name="actorPersonId" maxLength={36} defaultValue={filters.actorPersonId ?? ''} autoCapitalize="none" spellCheck={false} />
      <label htmlFor="audit-target-type">Target type</label><input id="audit-target-type" name="targetType" list="audit-target-options" maxLength={80} defaultValue={filters.targetType ?? ''} autoCapitalize="none" spellCheck={false}/>
      <datalist id="audit-target-options">{Object.entries(auditTargetLabels).map(([value,label])=><option key={value} value={value} label={label}/>)}</datalist>
      <label htmlFor="audit-target">Target ID</label><input id="audit-target" name="targetId" maxLength={36} defaultValue={filters.targetId ?? ''} autoCapitalize="none" spellCheck={false} />
      <label htmlFor="audit-reference">Reference contains</label><input id="audit-reference" name="reference" maxLength={120} defaultValue={filters.reference ?? ''} />
      <label htmlFor="audit-from">From (UTC)</label><input id="audit-from" name="from" type="date" defaultValue={filters.from ?? ''} />
      <label htmlFor="audit-to">Through (UTC)</label><input id="audit-to" name="to" type="date" defaultValue={filters.to ?? ''} />
      <small>Dates include the whole UTC day.</small>
      <div className="context-actions"><button className="button button-primary" type="submit">Apply filters</button><Link className="button button-secondary" href="/admin/audit">Clear filters</Link></div>
    </form>
  </details>;
}
function AuditAction({ action }: { action:string }) {
  const href=auditActionHistoryHref(action),label=auditActionLabel(action);
  return <>{href?<Link className="text-link" href={href}>{label}</Link>:label}
    {label!==action&&<details className="information-details"><summary>Recorded action code</summary><code>{action}</code></details>}</>;
}
function AuditActor({ id }: { id:string|null }) {
  if(id===null)return <>Private operator tooling</>;
  const history=operatorActorHistoryHref(id);
  return <><OperatorPerson id={id}/>
    {history&&<><br/><Link className="text-link" href={history}>Actions by this person</Link></>}</>;
}
function AuditTarget({ type,id }: { type:string;id:string }) {
  const record=operatorRecordHref(type,id),history=operatorTargetHistoryHref(type,id);
  return <>{Object.hasOwn(auditTargetLabels,type)?auditTargetLabels[type]:type}<br/>
    {record?.startsWith('/admin/people/')?<OperatorPerson id={id}/>:record?<Link className="text-link" href={record}><code>{id}</code></Link>:<code>{id}</code>}
    {history&&<><br/><Link className="text-link" href={history}>History for this record</Link></>}</>;
}
function AuditPagination({ filters, nextCursor }: { filters: AuditFilters; nextCursor: string | null }) {
  return <div className="context-actions" role="group" aria-label="Results pagination">
    {nextCursor ? <Link className="button button-secondary" href={auditPageHref(filters, nextCursor)}>Next page</Link> : <p className="hero-note">End of these results.</p>}
    <Link className="text-link" href={auditPageHref(filters)}>First page</Link>
  </div>;
}

export default async function AdminAudit({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={'/admin/audit'} context={context} />;
  const filters = parseAuditFilters(await searchParams);
  const page = filters ? await getAdminData(auditListApiPath(filters), parseAdminAudit) : null;
  const filtered = filters && Object.keys(filters).some(key => key !== 'after');
  return <AdminFrame active="audit" title="Operator history" description="View operator changes and application decisions.">
    {filtered&&<section aria-label="Applied history filters">
      {filters.targetId&&<p>{filters.targetType?`Target: ${Object.hasOwn(auditTargetLabels,filters.targetType)?auditTargetLabels[filters.targetType]:filters.targetType}`:'Target ID'} {filters.targetType&&operatorRecordHref(filters.targetType,filters.targetId)?.startsWith('/admin/people/')?<OperatorPerson id={filters.targetId}/>:<code>{filters.targetId}</code>}</p>}
      {filters.targetType&&!filters.targetId&&<p>Target type: {Object.hasOwn(auditTargetLabels,filters.targetType)?auditTargetLabels[filters.targetType]:filters.targetType}</p>}
      {filters.actorPersonId&&<p>Actions by <OperatorPerson id={filters.actorPersonId}/></p>}
      {filters.actorName&&<p>Actions by people named like <strong>{filters.actorName}</strong></p>}
      {filters.action&&<p>Action: {auditActionLabel(filters.action)}</p>}
    </section>}
    <AuditFiltersForm filters={filters ?? {}} />
    {!filters ? <InvalidAdminQuery /> : !page ? <AvailabilityPanel title="Operator history could not be loaded" description="Try again when the history service is available." action={<RetryButton />} /> : <>
      <div className="context-actions"><a className="button button-secondary" href={auditExportHref(filters)}>Export CSV</a><small>First 1,000 matching events.</small>{filtered && <small>Filters applied.</small>}</div>
      {page.items.length === 0 ? <p>{filtered ? 'No operator events match these filters.' : 'No operator events have been recorded.'}</p> : <AdminTable label="Operator history results"><thead><tr><th scope="col">Time</th><th scope="col">Action</th><th scope="col">Actor</th><th scope="col">Target</th><th scope="col">Reference</th></tr></thead>
        <tbody>{page.items.map(event => <tr key={event.id}><td><AdminDate value={event.occurredAt} /></td><td><AuditAction action={event.action}/></td><td className="admin-id"><AuditActor id={event.actorPersonId}/></td><td className="admin-id"><AuditTarget type={event.targetType} id={event.targetId}/></td><td>{event.reference}</td></tr>)}</tbody></AdminTable>}
      <AuditPagination filters={filters} nextCursor={page.nextCursor} />
    </>}
    <details className="information-details"><summary>What this history includes</summary><p>Operator actions recorded by AccessLobby. Organizations, Keycloak and connected apps keep additional histories. CSV export includes at most 1,000 matching events from the first page and does not add an event to this history.</p></details>
  </AdminFrame>;
}
