import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { governanceRoles, OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { OrganizationError, OrganizationStore, validId } from './organizations.js';
import { requirePrivilegedStepUp } from './platform-roles.js';

/**
 * BILL-001: plans and invoices, sent and settled by hand. Off unless
 * BILLING_ENABLED is exactly `true`. No payment detail is ever stored, and a
 * plan or an unpaid invoice changes nobody's access: removing a leaver must
 * work on the day a bill is late.
 */
export const billingContract = 'accesslobby.billing.v0.1' as const;
export const adminBillingContract = 'accesslobby.admin-billing.v0.1' as const;
export const billingEnabled = (value = process.env.BILLING_ENABLED) => value === 'true';
export const invoiceDueDays = 14;
const listLimit = 200;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

interface PlanRow { id: string; name: string; currency: string; amount_minor: string; period: 'month' | 'year'; included_people: number | null; retired_at: Date | null }
interface InvoiceRow { id: string; number: number; organization_id: string; organization_name: string; plan_name: string; currency: string; amount_minor: string;
  period_start: string; period_end: string; issued_at: Date; due_on: string; status: 'open' | 'paid' | 'cancelled'; settled_at: Date | null; payment_reference: string | null; overdue: boolean }
const planColumns = 'p.id,p.name,p.currency,p.amount_minor,p.period,p.included_people,p.retired_at';
const invoiceColumns = `id,number,organization_id,organization_name,plan_name,currency,amount_minor,period_start::text,period_end::text,issued_at,due_on::text,
  status,settled_at,payment_reference,status='open' AND due_on<(now() AT TIME ZONE 'UTC')::date AS overdue`;
const planView = (row: PlanRow) => ({ id: row.id, name: row.name, currency: row.currency, amountMinor: Number(row.amount_minor), period: row.period,
  includedPeople: row.included_people });
const invoiceView = (row: InvoiceRow) => ({ id: row.id, number: `AL-${String(row.number).padStart(6, '0')}`, organizationName: row.organization_name, planName: row.plan_name,
  currency: row.currency, amountMinor: Number(row.amount_minor), periodStart: row.period_start, periodEnd: row.period_end, issuedAt: row.issued_at.toISOString(),
  dueOn: row.due_on, status: row.status, overdue: row.overdue, settledAt: row.settled_at?.toISOString() ?? null, paymentReference: row.payment_reference });
const peopleCount = `(SELECT count(*)::int FROM organization_memberships m WHERE m.organization_id=o.id AND m.status='active')`;

/** A calendar day that exists, within a year of today. */
function day(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return fail(400, 'invalid_billing_change');
  const at = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== value || Math.abs(at - Date.now()) > 366 * 86_400_000) return fail(400, 'invalid_billing_change');
  return value;
}
const only = (value: unknown, keys: string[]): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== [...keys].sort().join()) return fail(400, 'invalid_billing_change');
  return value as Record<string, unknown>;
};

export class BillingStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore, private readonly organizations: OrganizationStore,
    private readonly enabled = billingEnabled()) {}

  private on() { if (!this.enabled) throw new OrganizationError(404, 'not_found'); }

  /** For an organization's owners and administrators. */
  async forOrganization(actor: string, orgId: string, auth?: AuthenticatedSubject) {
    this.on();
    return this.organizations.readWorkspace(actor, orgId, true, auth, async db => {
      const plan = (await db.query<PlanRow>(`SELECT ${planColumns} FROM organization_plans x JOIN billing_plans p ON p.id=x.plan_id WHERE x.organization_id=$1`, [orgId])).rows[0];
      const people = (await db.query<{ people: number }>(`SELECT ${peopleCount} AS people FROM organizations o WHERE o.id=$1`, [orgId])).rows[0]!.people;
      const invoices = (await db.query<InvoiceRow>(`SELECT ${invoiceColumns} FROM organization_invoices WHERE organization_id=$1 ORDER BY number DESC LIMIT ${listLimit}`, [orgId])).rows;
      return { contract: billingContract, organizationId: orgId.toLowerCase(), plan: plan ? planView(plan) : null, people, invoices: invoices.map(invoiceView) };
    });
  }

  async overview(actor: string, auth?: AuthenticatedSubject) {
    this.on();
    await this.operators.require(actor, 'roles');
    return this.operators.read(actor, async db => {
      const plans = (await db.query<PlanRow>(`SELECT ${planColumns} FROM billing_plans p WHERE p.retired_at IS NULL ORDER BY p.created_at,p.id LIMIT ${listLimit}`)).rows;
      const customers = (await db.query<PlanRow & { organization_id: string; organization_name: string; people: number }>(`SELECT ${planColumns},o.id AS organization_id,
        o.name AS organization_name,${peopleCount} AS people FROM organization_plans x JOIN billing_plans p ON p.id=x.plan_id JOIN organizations o ON o.id=x.organization_id
        ORDER BY lower(o.name),o.id LIMIT ${listLimit}`)).rows;
      const invoices = (await db.query<InvoiceRow>(`SELECT ${invoiceColumns} FROM organization_invoices ORDER BY status='open' DESC,number DESC LIMIT ${listLimit}`)).rows;
      return { contract: adminBillingContract, plans: plans.map(planView), invoices: invoices.map(invoiceView),
        customers: customers.map(row => ({ organizationId: row.organization_id, organizationName: row.organization_name, people: row.people, plan: planView(row) })) };
    }, auth);
  }

  /** One recorded change by a platform owner or administrator after a fresh second step. */
  private async change(actor: string, reference: unknown, auth: AuthenticatedSubject | undefined, action: string,
    work: (db: PoolClient) => Promise<{ target: string; type: 'billing_plan' | 'organization' | 'invoice'; changed: boolean }>) {
    this.on();
    await this.operators.require(actor, 'roles');
    if (!validOperatorReference(reference)) return fail(400, 'invalid_billing_reference');
    requirePrivilegedStepUp(auth);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      const role = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role=ANY($2::text[]) AND ${currentOperatorRole()} FOR SHARE`, [actor, governanceRoles]);
      if (person?.status !== 'active' || !role.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const { target, type, changed } = await work(db);
      if (changed) await db.query('INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,$3,$4,$5)', [actor, `billing.${action}`, type, target, reference]);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminBillingContract, id: target, changed };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async addPlan(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    const body = only(input, ['name', 'currency', 'amountMinor', 'period', 'includedPeople', 'reference']);
    const name = typeof body.name === 'string' ? body.name.trim() : '', { currency, amountMinor, period, includedPeople } = body;
    if (name.length < 2 || name.length > 80 || /[\x00-\x1f\x7f-\x9f]/.test(name) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) ||
        !Number.isSafeInteger(amountMinor) || (amountMinor as number) < 0 || (amountMinor as number) > 100_000_000_000 || !['month', 'year'].includes(period as string) ||
        !(includedPeople === null || Number.isSafeInteger(includedPeople) && (includedPeople as number) >= 1 && (includedPeople as number) <= 1_000_000)) return fail(400, 'invalid_billing_plan');
    return this.change(actor, body.reference, auth, 'plan_added', async db => {
      const id = randomUUID();
      await db.query('INSERT INTO billing_plans(id,name,currency,amount_minor,period,included_people,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, name, currency, amountMinor, period, includedPeople, actor]);
      return { target: id, type: 'billing_plan', changed: true };
    });
  }

  /** No new organization can be put on it. Those already on it stay. */
  async retirePlan(actor: string, planId: string, input: unknown, auth?: AuthenticatedSubject) {
    const body = only(input, ['reference']);
    if (!validId(planId)) return fail(404, 'billing_plan_not_found');
    return this.change(actor, body.reference, auth, 'plan_retired', async db => {
      const plan = (await db.query<{ retired_at: Date | null }>('SELECT retired_at FROM billing_plans WHERE id=$1 FOR UPDATE', [planId])).rows[0];
      if (!plan) return fail(404, 'billing_plan_not_found');
      if (!plan.retired_at) await db.query('UPDATE billing_plans SET retired_at=now() WHERE id=$1', [planId]);
      return { target: planId.toLowerCase(), type: 'billing_plan', changed: !plan.retired_at };
    });
  }

  async setPlan(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const body = only(input, ['planId', 'reference']), planId = body.planId;
    if (!validId(orgId)) return fail(404, 'organization_not_found');
    if (planId !== null && !validId(planId)) return fail(404, 'billing_plan_not_found');
    return this.change(actor, body.reference, auth, 'organization_plan_set', async db => {
      if (!(await db.query('SELECT 1 FROM organizations WHERE id=$1 FOR UPDATE', [orgId])).rowCount) return fail(404, 'organization_not_found');
      const now = (await db.query<{ plan_id: string | null }>('SELECT plan_id FROM organization_plans WHERE organization_id=$1', [orgId])).rows[0]?.plan_id ?? null;
      const wanted = planId === null ? null : (planId as string).toLowerCase(), result = { target: orgId.toLowerCase(), type: 'organization' as const };
      if (now === wanted) return { ...result, changed: false };
      if (wanted && !(await db.query('SELECT 1 FROM billing_plans WHERE id=$1 AND retired_at IS NULL FOR SHARE', [wanted])).rowCount) return fail(409, 'billing_plan_not_found');
      await db.query(`INSERT INTO organization_plans(organization_id,plan_id,changed_by) VALUES($1,$2,$3)
        ON CONFLICT(organization_id) DO UPDATE SET plan_id=EXCLUDED.plan_id,changed_by=EXCLUDED.changed_by,changed_at=now()`, [orgId, wanted, actor]);
      return { ...result, changed: true };
    });
  }

  /** Copies the name and price, so a later change never rewrites a bill. */
  async issue(actor: string, input: unknown, auth?: AuthenticatedSubject) {
    const body = only(input, ['organizationId', 'periodStart', 'reference']), start = day(body.periodStart), orgId = body.organizationId;
    if (!validId(orgId)) return fail(404, 'organization_not_found');
    return this.change(actor, body.reference, auth, 'invoice_issued', async db => {
      const row = (await db.query<PlanRow & { organization_name: string }>(`SELECT ${planColumns},o.name AS organization_name FROM organizations o JOIN organization_plans x ON x.organization_id=o.id
        JOIN billing_plans p ON p.id=x.plan_id WHERE o.id=$1 FOR UPDATE OF o`, [orgId])).rows[0];
      if (!row) return fail(409, 'organization_has_no_plan');
      if (Number(row.amount_minor) === 0) return fail(409, 'billing_plan_is_free');
      if ((await db.query("SELECT 1 FROM organization_invoices WHERE organization_id=$1 AND status<>'cancelled' AND period_start<($2::date+$3::interval)::date AND period_end>$2::date",
        [orgId, start, `1 ${row.period}`])).rowCount) return fail(409, 'invoice_period_taken');
      // Numbers follow one another without a gap, so writers take turns.
      await db.query('LOCK TABLE organization_invoices IN SHARE ROW EXCLUSIVE MODE');
      const id = randomUUID();
      await db.query(`INSERT INTO organization_invoices(id,number,organization_id,organization_name,plan_id,plan_name,currency,amount_minor,period_start,period_end,issued_by,due_on)
        SELECT $1,COALESCE(max(number),0)+1,$2,$3,$4,$5,$6,$7,$8::date,($8::date+$9::interval)::date,$10,(now() AT TIME ZONE 'UTC')::date+${invoiceDueDays} FROM organization_invoices`,
      [id, orgId, row.organization_name, row.id, row.name, row.currency, row.amount_minor, start, `1 ${row.period}`, actor]);
      return { target: id, type: 'invoice', changed: true };
    });
  }

  /** Paid needs the payment's own reference, so the same money is not counted from memory. */
  async settle(actor: string, invoiceId: string, input: unknown, auth?: AuthenticatedSubject) {
    const body = only(input, ['status', 'paymentReference', 'reference']), { status, paymentReference } = body;
    if (!validId(invoiceId)) return fail(404, 'invoice_not_found');
    if (status !== 'paid' && status !== 'cancelled' || (status === 'paid' ? !validOperatorReference(paymentReference) : paymentReference !== null)) return fail(400, 'invalid_billing_change');
    return this.change(actor, body.reference, auth, `invoice_${status}`, async db => {
      const row = (await db.query<{ status: string; payment_reference: string | null }>('SELECT status,payment_reference FROM organization_invoices WHERE id=$1 FOR UPDATE', [invoiceId])).rows[0];
      if (!row) return fail(404, 'invoice_not_found');
      const same = row.status === status && row.payment_reference === paymentReference;
      if (row.status !== 'open' && !same) return fail(409, 'invoice_closed');
      if (!same) await db.query('UPDATE organization_invoices SET status=$2,payment_reference=$3,settled_by=$4,settled_at=now() WHERE id=$1', [invoiceId, status, paymentReference, actor]);
      return { target: invoiceId.toLowerCase(), type: 'invoice', changed: !same };
    });
  }
}
