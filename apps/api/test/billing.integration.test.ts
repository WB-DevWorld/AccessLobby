import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { BillingStore } from '../src/billing.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorStore } from '../src/operators.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { companyAccessFixture } from './company-access-fixture.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

test('BILL-001: plans and invoices are sent and settled by hand, never change afterwards, and stay with one company', async () => {
  const f = await companyAccessFixture(); try {
    const issuer = 'https://iam.billing.example.test/realms/private', seconds = Math.floor(Date.now() / 1000);
    const signIn = async (personId: string): Promise<AuthenticatedSubject> => {
      const subject = randomUUID();
      await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, subject, personId]);
      return { issuer, subject, client: 'accesslobby-web', sid: randomUUID(), issuedAt: seconds - 1, expiresAt: seconds + 300, acr: '2' };
    };
    const staff = async (role: string) => {
      const id = randomUUID(); await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
      await manageOperatorRole(f.pool, id, 'grant', role as never, 'billing-fixture'); return { id, auth: await signIn(id) };
    };
    const operators = new OperatorStore(f.pool), billing = new BillingStore(f.pool, operators, f.organizations, true);
    const owner = await staff('platform_owner'), reader = await staff('support_reader'), aOwner = await signIn(f.aOwner), bOwner = await signIn(f.bOwner), james = await signIn(f.james);
    const a = f.companyA.id, reference = 'billing-001';

    const off = new BillingStore(f.pool, operators, f.organizations, false);
    await assert.rejects(off.forOrganization(f.aOwner, a, aOwner), code(404, 'not_found'));
    await assert.rejects(off.overview(owner.id, owner.auth), code(404, 'not_found'));

    const small = { name: 'Small company', currency: 'GHS', amountMinor: 25_000, period: 'month', includedPeople: 25, reference };
    await assert.rejects(billing.addPlan(reader.id, small, reader.auth), code(403, 'operator_access_denied'));
    await assert.rejects(billing.addPlan(owner.id, small, { ...owner.auth, acr: '1' }), code(403, 'operator_step_up_required'));
    for (const change of [{ amountMinor: -1 }, { amountMinor: 1.5 }, { currency: 'cedi' }, { period: 'week' }, { includedPeople: 0 }]) {
      await assert.rejects(billing.addPlan(owner.id, { ...small, ...change }, owner.auth), code(400, 'invalid_billing_plan'));
    }
    const plan = (await billing.addPlan(owner.id, small, owner.auth)).id;
    const issue = (periodStart: string, organizationId = a) => billing.issue(owner.id, { organizationId, periodStart, reference }, owner.auth);
    const today = new Date().toISOString().slice(0, 10), later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    await assert.rejects(issue(today), code(409, 'organization_has_no_plan'));
    assert.equal((await billing.setPlan(owner.id, a, { planId: plan, reference }, owner.auth)).changed, true);
    assert.equal((await billing.setPlan(owner.id, a, { planId: plan, reference }, owner.auth)).changed, false);

    const first = (await issue(today)).id;
    await assert.rejects(issue(today), code(409, 'invoice_period_taken'));
    await assert.rejects(issue('2026-02-30'), code(400, 'invalid_billing_change'));
    const settle = (id: string, status: string, paymentReference: string | null) => billing.settle(owner.id, id, { status, paymentReference, reference }, owner.auth);
    await assert.rejects(settle(first, 'paid', null), code(400, 'invalid_billing_change'));
    assert.equal((await settle(first, 'paid', 'MOMO-778899')).changed, true);
    assert.equal((await settle(first, 'paid', 'MOMO-778899')).changed, false, 'the same answer twice records one payment');
    await assert.rejects(settle(first, 'cancelled', null), code(409, 'invoice_closed'));
    const second = (await issue(later)).id;
    await settle(second, 'cancelled', null);
    await issue(later);

    // A new price is a new plan. Bills keep the price they were sent with.
    await billing.retirePlan(owner.id, plan, { reference }, owner.auth);
    await assert.rejects(billing.setPlan(owner.id, f.companyB.id, { planId: plan, reference }, owner.auth), code(409, 'billing_plan_not_found'));
    for (const sql of ['UPDATE billing_plans SET amount_minor=1', 'UPDATE organization_invoices SET amount_minor=1', "UPDATE organization_invoices SET status='open',settled_at=NULL WHERE status='paid'"]) {
      await assert.rejects(f.pool.query(sql), sql);
    }

    const seen = await billing.forOrganization(f.aOwner, a, aOwner);
    assert.deepEqual([seen.plan?.name, seen.plan?.amountMinor, seen.invoices.map(invoice => [invoice.number, invoice.status, invoice.amountMinor])],
      ['Small company', 25_000, [['AL-000003', 'open', 25_000], ['AL-000002', 'cancelled', 25_000], ['AL-000001', 'paid', 25_000]]]);
    assert(seen.people >= 2);
    const other = await billing.forOrganization(f.bOwner, f.companyB.id, bOwner);
    assert.deepEqual([other.plan, other.invoices], [null, []]);
    await assert.rejects(billing.forOrganization(f.bOwner, a, bOwner), code(404, 'organization_not_found'));
    await assert.rejects(billing.forOrganization(f.james, a, james), code(403, 'membership_permission_denied'));
    assert.deepEqual((await billing.overview(owner.id, owner.auth)).customers.map(row => row.organizationId), [a]);
    const audit = (await f.pool.query("SELECT action FROM operator_audit_events WHERE action LIKE 'billing.%' ORDER BY id")).rows.map(row => row.action);
    assert.deepEqual(audit, ['billing.plan_added', 'billing.organization_plan_set', 'billing.invoice_issued', 'billing.invoice_paid', 'billing.invoice_issued',
      'billing.invoice_cancelled', 'billing.invoice_issued', 'billing.plan_retired']);
  } finally { await f.close(); }
});
