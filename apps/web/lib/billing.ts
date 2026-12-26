import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { operatorStepUpDenied } from './operator-step-up-remedy';
import { validPersonReference } from './person-controls-model';
import { error, exactFields, gate, redirect, type Dependencies } from './platform-governance-action';

/** BILL-001: plans and invoices, sent and settled by hand. The API and the website get the same switch. */
export const billingEnabled = (value = process.env.BILLING_ENABLED) => value === 'true';
export const billingContract = 'accesslobby.billing.v0.1';
export const adminBillingContract = 'accesslobby.admin-billing.v0.1';
export const adminBillingPath = '/admin/billing';
export const billingPath = (id: string) => `/organizations/${id}/billing`;

export type Plan = { id: string; name: string; currency: string; amountMinor: number; period: 'month' | 'year'; includedPeople: number | null };
export type Invoice = { id: string; number: string; organizationName: string; planName: string; currency: string; amountMinor: number; periodStart: string; periodEnd: string;
  issuedAt: string; dueOn: string; status: 'open' | 'paid' | 'cancelled'; overdue: boolean; settledAt: string | null; paymentReference: string | null };
export type OrganizationBilling = { plan: Plan | null; people: number; invoices: Invoice[] };
export type AdminBilling = { plans: Plan[]; customers: { organizationId: string; organizationName: string; people: number; plan: Plan }[]; invoices: Invoice[] };

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 200): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const day = (value: unknown): value is string => text(value, 10) && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));
const instant = (value: unknown): value is string => text(value, 40) && Number.isFinite(Date.parse(value));
const bad = (): never => { throw new Error('Malformed billing answer'); };

function plan(value: unknown): Plan {
  if (!record(value) || !adminUuid(value.id) || !text(value.name) || !text(value.currency, 3) || !whole(value.amountMinor) || (value.period !== 'month' && value.period !== 'year') ||
      !(value.includedPeople === null || whole(value.includedPeople))) return bad();
  return { id: value.id, name: value.name, currency: value.currency, amountMinor: value.amountMinor, period: value.period, includedPeople: value.includedPeople };
}
function invoice(value: unknown): Invoice {
  if (!record(value) || !adminUuid(value.id) || !text(value.number, 20) || !text(value.organizationName) || !text(value.planName) || !text(value.currency, 3) || !whole(value.amountMinor) ||
      !day(value.periodStart) || !day(value.periodEnd) || !instant(value.issuedAt) || !day(value.dueOn) || !['open', 'paid', 'cancelled'].includes(value.status as string) ||
      typeof value.overdue !== 'boolean' || !(value.settledAt === null || instant(value.settledAt)) || !(value.paymentReference === null || text(value.paymentReference, 120))) return bad();
  return { id: value.id, number: value.number, organizationName: value.organizationName, planName: value.planName, currency: value.currency, amountMinor: value.amountMinor,
    periodStart: value.periodStart, periodEnd: value.periodEnd, issuedAt: value.issuedAt, dueOn: value.dueOn, status: value.status as Invoice['status'], overdue: value.overdue,
    settledAt: value.settledAt, paymentReference: value.paymentReference };
}
const list = <T>(value: unknown, parse: (item: unknown) => T): T[] => Array.isArray(value) ? value.map(parse) : bad();

export function parseOrganizationBilling(value: unknown): OrganizationBilling | null {
  try {
    if (!record(value) || value.contract !== billingContract || !whole(value.people)) return null;
    return { plan: value.plan === null ? null : plan(value.plan), people: value.people, invoices: list(value.invoices, invoice) };
  } catch { return null; }
}
export function parseAdminBilling(value: unknown): AdminBilling | null {
  try {
    if (!record(value) || value.contract !== adminBillingContract) return null;
    return { plans: list(value.plans, plan), invoices: list(value.invoices, invoice), customers: list(value.customers, item => {
      if (!record(item) || !adminUuid(item.organizationId) || !text(item.organizationName) || !whole(item.people)) return bad();
      return { organizationId: item.organizationId, organizationName: item.organizationName, people: item.people, plan: plan(item.plan) };
    }) };
  } catch { return null; }
}

export const money = (minor: number, currency: string) => `${currency} ${new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100)}`;
export const planPrice = (item: Plan) => item.amountMinor === 0 ? 'Free' : `${money(item.amountMinor, item.currency)} a ${item.period}`;
/** A calendar day is the same day everywhere, so it is never moved to a time zone. */
export const calendarDay = (value: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
export const invoiceState = (item: Invoice) => item.status === 'paid' ? { label: 'Paid', tone: 'success' as const } : item.status === 'cancelled' ? { label: 'Cancelled', tone: 'neutral' as const }
  : item.overdue ? { label: 'Late', tone: 'warning' as const } : { label: 'To pay', tone: 'neutral' as const };

export const billingNotices: Record<string, string> = {
  saved: 'Saved.',
  unchanged: 'Nothing changed: it was already so.',
  operator_step_up_required: 'This needs a fresh second sign-in step. Verify access, then submit again.',
  invalid_billing_plan: 'Give a name, a price, a three-letter currency and a period. Nothing was saved.',
  invalid_billing_change: 'Check the date and the payment reference. Nothing was saved.',
  invalid_billing_reference: 'Give a change reference of 4 to 120 characters without spaces.',
  billing_plan_not_found: 'That plan is no longer offered. Choose another one.',
  billing_plan_is_free: 'A free plan has no invoices.',
  organization_not_found: 'No organization has that ID.',
  organization_has_no_plan: 'Put the organization on a plan first.',
  invoice_period_taken: 'There is already an invoice for part of that period.',
  invoice_not_found: 'That invoice was not found.',
  invoice_closed: 'That invoice is already paid or cancelled.',
  unavailable: 'The result could not be confirmed. Check the lists below before trying again.',
};

/** What a person types as a price ("250" or "250.50") in the smallest unit. */
export function minorAmount(value: string): number | null {
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
  const [units, part = ''] = value.split('.');
  return Number(units) * 100 + Number(part.padEnd(2, '0'));
}

type Change = { method: string; path: string; body: object };
/** The one API call a form stands for, or null when it is not one of ours. */
export function billingChange(form: URLSearchParams): Change | null {
  const get = (name: string) => form.get(name)?.trim() ?? '', reference = get('reference'), fields = (...names: string[]) => exactFields(form, ['intent', 'reference', ...names]);
  if (!validPersonReference(reference)) return null;
  const base = '/v1/admin/billing', id = (name: string) => adminUuid(get(name)) ? get(name).toLowerCase() : null;
  switch (get('intent')) {
    case 'add-plan': {
      const amountMinor = minorAmount(get('price')), people = get('includedPeople');
      if (!fields('name', 'price', 'currency', 'period', 'includedPeople') || amountMinor === null || !/^\d{0,7}$/.test(people)) return null;
      return { method: 'POST', path: `${base}/plans`, body: { name: get('name'), amountMinor, currency: get('currency').toUpperCase(), period: get('period'), includedPeople: people ? Number(people) : null, reference } };
    }
    case 'retire-plan': return fields('planId') && id('planId') ? { method: 'POST', path: `${base}/plans/${id('planId')}/retire`, body: { reference } } : null;
    case 'set-plan': return fields('organizationId', 'planId') && id('organizationId') && (get('planId') === '' || id('planId'))
      ? { method: 'PUT', path: `${base}/organizations/${id('organizationId')}/plan`, body: { planId: id('planId'), reference } } : null;
    case 'issue': return fields('organizationId', 'periodStart') && id('organizationId')
      ? { method: 'POST', path: `${base}/invoices`, body: { organizationId: id('organizationId'), periodStart: get('periodStart'), reference } } : null;
    case 'settle': {
      const status = get('status');
      return fields('invoiceId', 'status', 'paymentReference') && id('invoiceId') && (status === 'paid' || status === 'cancelled')
        ? { method: 'POST', path: `${base}/invoices/${id('invoiceId')}/settle`, body: { status, paymentReference: status === 'paid' ? get('paymentReference') : null, reference } } : null;
    }
    default: return null;
  }
}

export async function handleBillingChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (!billingEnabled()) return error('Not found', 404);
  const form = await gate(request, expectedOrigin, dependencies, adminBillingPath, access => access.capabilities.manageRoles === true);
  if (form instanceof Response) return form;
  const wanted = billingChange(form);
  if (!wanted) return error('Invalid billing change', 400);
  let notice = 'unavailable';
  try {
    const response = await dependencies.api(wanted.path, { method: wanted.method, body: wanted.body });
    if (response.status === 401) return actionNotSavedRedirect(adminBillingPath, expectedOrigin);
    const body = await response.json().catch(() => ({})) as Row & { error?: string };
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok) notice = body.contract === adminBillingContract && typeof body.changed === 'boolean' ? body.changed ? 'saved' : 'unchanged' : 'unavailable';
    else if (typeof body.error === 'string' && !['saved', 'unchanged'].includes(body.error) && Object.hasOwn(billingNotices, body.error)) notice = body.error;
    else if (response.status === 403) return error('Platform administrator access required', 403);
  } catch { /* Uncertain; the page shows what is saved. */ }
  return redirect(`${adminBillingPath}?notice=${notice}`, expectedOrigin);
}
