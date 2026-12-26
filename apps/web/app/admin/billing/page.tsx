import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { adminBillingPath as path, billingEnabled, billingNotices, calendarDay, invoiceState, money, parseAdminBilling, planPrice, type AdminBilling } from '@/lib/billing';
import { AdminAccessState, AdminFrame, AdminTable, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Plans and invoices · Operator console' };
const action = `${path}/action`;

function Reference({ id }: { id: string }) {
  return <><label htmlFor={id}>Change reference</label>
    <input id={id} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} /></>;
}

/** BILL-001: plans, who is on them, and invoices. Needs a fresh second sign-in step for every change. */
export default async function AdminBillingPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  if (!billingEnabled()) notFound();
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={path} context={context} />;
  const { notice: key } = await searchParams, notice = typeof key === 'string' && Object.hasOwn(billingNotices, key) ? key : null, saved = notice === 'saved' || notice === 'unchanged';
  const canManage = context.access.capabilities.manageRoles === true, data = canManage ? await getAdminData('/v1/admin/billing', parseAdminBilling) : null;
  return <AdminFrame active="billing" title="Plans and invoices" description="Payments are made elsewhere and recorded here. A plan or a late invoice changes nobody’s access.">
    {notice && <div className={`context-alert${saved ? ' context-success' : ''}`} role={saved ? 'status' : 'alert'}><p>{billingNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {!canManage ? <p>Only a platform owner or administrator can see this.</p>
      : !data ? <AvailabilityPanel title="Plans and invoices could not be loaded" description="Nothing has changed. Please try again." action={<RetryButton />} /> : <Billing data={data} />}
  </AdminFrame>;
}

function Billing({ data }: { data: AdminBilling }) {
  const { plans, customers, invoices } = data;
  return <>
    <section aria-labelledby="invoices"><h2 id="invoices">Invoices</h2>
      {!invoices.length ? <p>None yet.</p> : <AdminTable label="Invoices"><thead><tr><th scope="col">Invoice</th><th scope="col">Organization</th><th scope="col">Amount</th><th scope="col">State</th><th scope="col">Next step</th></tr></thead>
        <tbody>{invoices.map(item => { const state = invoiceState(item); return <tr key={item.id}>
          <td>{item.number}<br />{calendarDay(item.periodStart)} to {calendarDay(item.periodEnd)}</td><td>{item.organizationName}<br />{item.planName}</td><td>{money(item.amountMinor, item.currency)}</td>
          <td><StatusBadge tone={state.tone}>{state.label}</StatusBadge>{item.status === 'open' && <><br />Pay by {calendarDay(item.dueOn)}</>}{item.paymentReference && <><br />{item.paymentReference}</>}</td>
          <td>{item.status !== 'open' ? 'None' : <details className="information-details"><summary>Paid or cancel<span className="sr-only"> {item.number}</span></summary>
            <ActionForm className="context-form" action={action} method="post"><input type="hidden" name="intent" value="settle" /><input type="hidden" name="invoiceId" value={item.id} />
              <label htmlFor={`payment-${item.id}`}>Payment’s own reference (when paid)</label><input id={`payment-${item.id}`} name="paymentReference" maxLength={120} autoCapitalize="none" spellCheck={false} />
              <Reference id={`settle-${item.id}`} />
              <div className="context-actions"><button className="button button-primary" type="submit" name="status" value="paid">Record as paid</button>
                <button className="button button-danger" type="submit" name="status" value="cancelled" data-confirm={`Cancel ${item.number}? This cannot be undone. You can send a new one.`}>Cancel invoice</button></div>
            </ActionForm></details>}</td></tr>; })}</tbody></AdminTable>}
      {customers.length > 0 && <details className="information-details"><summary>Send an invoice</summary><ActionForm className="context-form" action={action} method="post" pendingLabel="Sending…"><input type="hidden" name="intent" value="issue" />
        <label htmlFor="invoice-organization">Organization</label><select id="invoice-organization" name="organizationId" required>{customers.map(row => <option key={row.organizationId} value={row.organizationId}>{row.organizationName} ({planPrice(row.plan)})</option>)}</select>
        <label htmlFor="invoice-start">First day of the period</label><input id="invoice-start" name="periodStart" type="date" required />
        <Reference id="invoice-reference" /><button className="button button-primary" type="submit" data-confirm="Send this invoice? The organization sees it at once, and it cannot be changed afterwards.">Send invoice</button></ActionForm></details>}
    </section>
    <section aria-labelledby="customers"><h2 id="customers">Organizations on a plan</h2>
      {!customers.length ? <p>None yet.</p> : <AdminTable label="Organizations on a plan"><thead><tr><th scope="col">Organization</th><th scope="col">Plan</th><th scope="col">People</th></tr></thead>
        <tbody>{customers.map(row => <tr key={row.organizationId}><td><Link href={`/admin/organizations/${row.organizationId}`}>{row.organizationName}</Link></td><td>{row.plan.name}<br />{planPrice(row.plan)}</td>
          <td>{row.people}{row.plan.includedPeople !== null && ` of ${row.plan.includedPeople}`}</td></tr>)}</tbody></AdminTable>}
      <details className="information-details"><summary>Change an organization’s plan</summary><ActionForm className="context-form" action={action} method="post"><input type="hidden" name="intent" value="set-plan" />
        <label htmlFor="plan-organization">Organization ID</label><input id="plan-organization" name="organizationId" required minLength={36} maxLength={36} autoCapitalize="none" spellCheck={false} />
        <label htmlFor="plan-choice">Plan</label><select id="plan-choice" name="planId"><option value="">No plan</option>{plans.map(item => <option key={item.id} value={item.id}>{item.name} ({planPrice(item)})</option>)}</select>
        <Reference id="plan-reference" /><button className="button button-primary" type="submit">Save plan</button></ActionForm></details>
    </section>
    <section aria-labelledby="plans"><h2 id="plans">Plans on offer</h2>
      {!plans.length ? <p>None yet.</p> : <ul className="context-list">{plans.map(item => <li key={item.id}><div><strong>{item.name}</strong></div>
        <p>{planPrice(item)}{item.includedPeople !== null && ` · up to ${item.includedPeople} people`}</p>
        <details className="information-details"><summary>Stop offering<span className="sr-only"> {item.name}</span></summary><ActionForm className="context-form" action={action} method="post">
          <input type="hidden" name="intent" value="retire-plan" /><input type="hidden" name="planId" value={item.id} /><p>Organizations already on it stay on it.</p>
          <Reference id={`retire-${item.id}`} /><button className="button button-danger" type="submit">Stop offering it</button></ActionForm></details></li>)}</ul>}
      <details className="information-details" open={!plans.length}><summary>Add a plan</summary><ActionForm className="context-form" action={action} method="post"><input type="hidden" name="intent" value="add-plan" />
        <label htmlFor="new-name">Name</label><input id="new-name" name="name" required minLength={2} maxLength={80} />
        <label htmlFor="new-price">Price</label><input id="new-price" name="price" required inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" />
        <label htmlFor="new-currency">Currency</label><input id="new-currency" name="currency" required defaultValue="GHS" pattern="[A-Za-z]{3}" maxLength={3} />
        <label htmlFor="new-period">Paid every</label><select id="new-period" name="period"><option value="month">Month</option><option value="year">Year</option></select>
        <label htmlFor="new-people">People included (leave empty for any number)</label><input id="new-people" name="includedPeople" inputMode="numeric" pattern="\d{0,7}" />
        <p>A plan’s price never changes. For a new price, add a new plan.</p>
        <Reference id="new-reference" /><button className="button button-primary" type="submit">Add plan</button></ActionForm></details>
    </section>
  </>;
}
