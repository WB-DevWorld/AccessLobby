import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { OrganizationTabs } from '@/components/organization-tabs';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { billingEnabled, billingPath, calendarDay, invoiceState, money, parseOrganizationBilling, planPrice, type OrganizationBilling } from '@/lib/billing';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspaceHref, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Plan and invoices', robots: { index: false, follow: false } };

/** BILL-001. What the organization is on and what it was sent. Paying happens elsewhere. */
export default async function OrganizationBillingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: source } = await params;
  if (!billingEnabled() || !workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = billingPath(id), identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  let data: OrganizationBilling | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/organizations/${id}/billing`); status = response.status;
    if (response.ok) data = parseOrganizationBilling(await response.json());
  } catch { /* An outage never reads as "no invoices". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  const frame = (children: React.ReactNode) => <AppShell active="contexts" returnTo={path} title="Plan and invoices" description="What your organization is on, and what it was sent."
    personStatus={identity.person.status} actions={<Link className="button button-secondary button-compact" href={`${workspaceHref(id, 'overview')}?section=settings`}>Back to settings</Link>}>
    <OrganizationTabs id={id} active="settings" />{children}</AppShell>;
  if (status === 403 || status === 404) return frame(<AvailabilityPanel title="Only owners and administrators see this" description="Ask one of them about the plan or an invoice." />);
  if (!data) return frame(<AvailabilityPanel title="This could not be loaded" description="Nothing has changed. Please try again." action={<RetryButton />} />);
  const { plan, people } = data, over = plan?.includedPeople != null && people > plan.includedPeople;
  return frame(<>
    <SurfaceCard title={plan ? plan.name : 'No plan'}>
      {plan ? <><p><strong>{planPrice(plan)}</strong></p>
        <p>{people} {people === 1 ? 'person' : 'people'}{plan.includedPeople !== null && <> of {plan.includedPeople} included</>}</p>
        {over && <p className="context-alert" role="status">You have more people than your plan includes. Nobody loses access; we will contact you about it.</p>}</>
        : <p>Your organization is not on a paid plan. Nothing is owed.</p>}
    </SurfaceCard>
    <SurfaceCard title="Invoices">
      {!data.invoices.length ? <p>No invoices yet.</p> : <ul className="context-list">{data.invoices.map(item => { const state = invoiceState(item); return <li key={item.id}>
        <div><strong>{item.number}</strong> <StatusBadge tone={state.tone}>{state.label}</StatusBadge></div>
        <p><strong>{money(item.amountMinor, item.currency)}</strong> · {item.planName}</p>
        <details className="information-details fold"><summary>Details<span className="sr-only"> of {item.number}</span></summary><dl>
          <DataRow label="For">{item.organizationName}</DataRow>
          <DataRow label="Period">{calendarDay(item.periodStart)} to {calendarDay(item.periodEnd)}</DataRow>
          <DataRow label="Sent"><LocalTime value={item.issuedAt} /></DataRow>
          {item.status === 'open' && <DataRow label="Pay by">{calendarDay(item.dueOn)}</DataRow>}
          {item.settledAt && <DataRow label={item.status === 'paid' ? 'Paid' : 'Cancelled'}><LocalTime value={item.settledAt} />{item.paymentReference && ` · ${item.paymentReference}`}</DataRow>}
        </dl></details></li>; })}</ul>}
      <p>A late invoice never stops anyone from signing in or from removing a person who left.</p>
    </SurfaceCard>
  </>);
}
