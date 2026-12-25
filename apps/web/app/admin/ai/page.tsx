import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { aiDescriptionNote, aiHealth, aiNotices, aiQueryString, aiStateLabels, aiStates, dollars, parseAiPageQuery, parseAiView, type AiView } from '@/lib/platform-ai';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'AI · Operator console' };

/** AIC-001: AI health, spending, its switch and limit, and the texts it writes. */
export default async function AiPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/ai" context={context} />;
  const { notice: key, ...source } = await searchParams, query = parseAiPageQuery(source);
  const view = query ? await getAdminData(`/v1/admin/ai${aiQueryString(query)}`, parseAiView) : null;
  const notice = typeof key === 'string' && Object.hasOwn(aiNotices, key) ? key : null;
  const saved = notice !== null && ['saved', 'retried', 'unchanged'].includes(notice);
  const canManage = context.access.capabilities.manageRegistration === true;
  return <AdminFrame active="ai" title="AI" description="AI writes the long descriptions of listed apps. See how it is doing, what it costs and which texts it wrote.">
    {notice && <div className={`context-alert${saved ? ' context-success' : ''}`} role={saved ? 'status' : 'alert'}>
      <p>{aiNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {!query ? <InvalidAdminQuery /> : !view ? <AvailabilityPanel title="AI could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} /> : <>
      <Overview view={view} canManage={canManage} />
      <section aria-labelledby="ai-texts">
        <h2 id="ai-texts">Long descriptions</h2>
        <form className="context-form admin-search" method="get" action="/admin/ai" role="search" aria-label="Filter long descriptions">
          <label htmlFor="ai-state">State</label>
          <div className="admin-search-controls"><select id="ai-state" name="state" defaultValue={query.state ?? ''}>
            <option value="">All states</option>{aiStates.map(state => <option key={state} value={state}>{aiStateLabels[state]} ({view.counts[state]})</option>)}</select>
            <button className="button button-primary" type="submit">Apply filter</button><Link className="button button-secondary" href="/admin/ai">Clear filter</Link></div>
        </form>
        {!view.descriptions.length ? <p>{query.state || query.after ? 'No descriptions match this filter.' : 'Nothing yet. An app joins the queue when its owner lists it in the public directory.'}</p>
          : <AdminTable label="Long descriptions"><thead><tr><th scope="col">App</th><th scope="col">State</th><th scope="col">What happened</th><th scope="col">Cost so far</th><th scope="col">Next step</th></tr></thead>
            <tbody>{view.descriptions.map(row => <tr key={row.applicationId}>
              <td><Link href={`/admin/applications/${row.applicationId}`}>{row.name}</Link><br /><code>{row.clientId}</code></td>
              <td>{aiStateLabels[row.state]}</td>
              <td>{aiDescriptionNote(row)}</td>
              <td>{dollars(row.costMicros)}</td>
              <td>{row.state === 'failed' ? canManage ? <ActionForm action="/admin/ai/retry" method="post" pendingLabel="Queuing…"><input type="hidden" name="applicationId" value={row.applicationId} />
                <button className="button button-secondary button-compact" type="submit" aria-label={`Try again for ${row.name}`}>Try again</button></ActionForm> : 'An operator who may change AI can try again.'
                : row.state === 'waiting' && row.listed && row.nextTryAt ? <>Not before <AdminDate value={row.nextTryAt} /></>
                  : row.state === 'written' && row.origin !== 'owner' && row.listed ? <Link href={`/directory/${row.clientId}`} prefetch={false}>Read the text</Link> : 'None'}</td>
            </tr>)}</tbody></AdminTable>}
        <div className="context-actions" role="group" aria-label="Long description pages">
          {view.nextCursor && <Link className="button button-secondary" href={`/admin/ai${aiQueryString({ state: query.state, after: view.nextCursor })}`}>Next page</Link>}
          {query.after && <Link className="text-link" href={`/admin/ai${aiQueryString({ state: query.state })}`}>First page</Link>}</div>
      </section>
    </>}
  </AdminFrame>;
}

function Overview({ view, canManage }: { view: AiView; canManage: boolean }) {
  const { setting, spending, writer } = view, health = aiHealth(view);
  return <section aria-labelledby="ai-overview">
    <h2 id="ai-overview">Status and spending</h2>
    <dl className="admin-detail">
      <div><dt>Status</dt><dd><StatusBadge tone={health.tone}>{health.label}</StatusBadge><p>{health.detail}</p></dd></div>
      <div><dt>Spent this month</dt><dd>{dollars(spending.monthMicros)} of {dollars(setting.monthlyLimitUsd * 1_000_000)}
        <p>An estimate from the provider’s published prices, for all AI in AccessLobby since the first of the month (UTC). A request that broke off counts as {dollars(spending.reserveMicros)}. No new text is started when less than {dollars(spending.reserveMicros)} is left.</p></dd></div>
      <div><dt>Writer last checked</dt><dd>{writer.seenAt ? <AdminDate value={writer.seenAt} /> : 'Never'}</dd></div>
      <div><dt>Started in the last 24 hours</dt><dd>{writer.startedToday}{writer.dailyLimit !== null && <> of {writer.dailyLimit} allowed</>}</dd></div>
      <div><dt>Setting last changed</dt><dd>{setting.changedAt ? <><AdminDate value={setting.changedAt} /> · {setting.reference}</> : 'Never (on by default, up to the ceiling)'}</dd></div>
    </dl>
    {canManage ? <ActionForm key={setting.version} className="context-form" action="/admin/ai/action" method="post" pendingLabel="Saving AI setting…">
      <input type="hidden" name="expectedVersion" value={setting.version} />
      <label htmlFor="ai-limit">Monthly limit in US dollars</label>
      <input id="ai-limit" name="monthlyLimitUsd" type="number" inputMode="numeric" required min={1} max={setting.ceilingUsd} step={1} defaultValue={setting.monthlyLimitUsd} aria-describedby="ai-limit-help" />
      <small id="ai-limit-help">From 1 to {setting.ceilingUsd}. The owner set {setting.ceilingUsd} as the ceiling, and it cannot be raised here.</small>
      <label htmlFor="ai-reference">Change reference</label>
      <input id="ai-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="ai-reference-help" />
      <small id="ai-reference-help">A short note for the operator history, without spaces. Needs a fresh second sign-in step.</small>
      <div className="context-actions">{setting.enabled ? <>
        <button className="button button-primary" type="submit" name="enabled" value="true">Save limit</button>
        <button className="button button-danger" type="submit" name="enabled" value="false" data-confirm="Turn AI off? Waiting apps keep their place.">Turn AI off</button></>
        : <button className="button button-primary" type="submit" name="enabled" value="true">Turn AI on</button>}</div>
    </ActionForm> : <p>Only a platform owner, platform administrator or application operator can change this.</p>}
  </section>;
}
