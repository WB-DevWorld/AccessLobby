import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminBillingContract, billingChange, calendarDay, handleBillingChange, minorAmount, money, parseAdminBilling, parseOrganizationBilling, planPrice } from '../lib/billing';
import { accountLoginReturn, operatorLoginReturn } from '../lib/auth-return';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://accesslobby.example.test';
const plan = { id, name: 'Small company', currency: 'GHS', amountMinor: 25_000, period: 'month', includedPeople: 25 };
const invoice = { id, number: 'AL-000001', organizationName: 'Kitchen', planName: plan.name, currency: 'GHS', amountMinor: 25_000, periodStart: '2027-01-01', periodEnd: '2027-02-01',
  issuedAt: '2026-12-25T10:00:00.000Z', dueOn: '2027-01-08', status: 'open', overdue: false, settledAt: null, paymentReference: null };
const change = (body: Record<string, string>) => billingChange(new URLSearchParams({ reference: 'price-001', ...body }));

test('BILL-001: amounts and days are read and shown exactly', () => {
  assert.deepEqual(['250', '250.5', '250.05', '0.1', '-1', '1,000', '1.234', ''].map(minorAmount), [25_000, 25_050, 25_005, 10, null, null, null, null]);
  assert.equal(money(123_456_789, 'GHS'), 'GHS 1,234,567.89');
  assert.equal(planPrice(plan as never), 'GHS 250.00 a month');
  assert.equal(calendarDay('2027-01-01'), '1 January 2027');
  const answer = { contract: 'accesslobby.billing.v0.1', plan, people: 3, invoices: [invoice] };
  assert.equal(parseOrganizationBilling(answer)?.invoices[0]?.number, 'AL-000001');
  for (const part of [{ amountMinor: '25000' }, { status: 'late' }, { dueOn: '2027-13-01' }, { id: 'x' }]) assert.equal(parseOrganizationBilling({ ...answer, invoices: [{ ...invoice, ...part }] }), null, JSON.stringify(part));
  assert.equal(parseAdminBilling({ contract: adminBillingContract, plans: [plan], customers: [{ organizationId: id, organizationName: 'Kitchen', people: 3, plan }], invoices: [] })?.customers.length, 1);
  assert.deepEqual([accountLoginReturn(`/organizations/${id}/billing`), accountLoginReturn(`/apps/manage/${id}/billing`), operatorLoginReturn('/admin/billing')], [`/organizations/${id}/billing`, null, '/admin/billing']);
});

test('BILL-001: each form stands for one exact change', () => {
  assert.deepEqual(change({ intent: 'add-plan', name: 'Small', price: '250', currency: 'ghs', period: 'month', includedPeople: '' }),
    { method: 'POST', path: '/v1/admin/billing/plans', body: { name: 'Small', amountMinor: 25_000, currency: 'GHS', period: 'month', includedPeople: null, reference: 'price-001' } });
  assert.deepEqual(change({ intent: 'set-plan', organizationId: id, planId: '' }), { method: 'PUT', path: `/v1/admin/billing/organizations/${id}/plan`, body: { planId: null, reference: 'price-001' } });
  assert.deepEqual(change({ intent: 'settle', invoiceId: id, status: 'cancelled', paymentReference: 'left over' })?.body, { status: 'cancelled', paymentReference: null, reference: 'price-001' });
  for (const wrong of [{ intent: 'add-plan', name: 'Small', price: 'free', currency: 'GHS', period: 'month', includedPeople: '' }, { intent: 'settle', invoiceId: id, status: 'open', paymentReference: '' },
    { intent: 'retire-plan', planId: '../people' }, { intent: 'issue', organizationId: id, periodStart: '2027-01-01', extra: '1' }]) assert.equal(change(wrong as never), null, JSON.stringify(wrong));
});

test('BILL-001: nothing is sent while it is switched off, and only a clear answer reads as saved', async t => {
  const calls: string[] = [];
  const send = (reply: () => Response, manage = true) => handleBillingChange(new Request(`${origin}/admin/billing/action`, { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ intent: 'retire-plan', planId: id, reference: 'price-001' }) }), origin,
  { getAccess: async () => ({ state: 'ready', access: { roles: [], capabilities: { read: true, manageRoles: manage } } }) as never, api: async path => { calls.push(path); return reply(); } });
  const notice = async (reply: () => Response) => new URL((await send(reply)).headers.get('location')!).searchParams.get('notice');
  assert.equal((await send(() => Response.json({}))).status, 404);
  process.env.BILLING_ENABLED = 'true'; t.after(() => { delete process.env.BILLING_ENABLED; });
  assert.equal(await notice(() => Response.json({ contract: adminBillingContract, changed: true })), 'saved');
  assert.equal(await notice(() => Response.json({ changed: true })), 'unavailable');
  assert.equal(await notice(() => Response.json({ error: 'billing_plan_not_found' }, { status: 404 })), 'billing_plan_not_found');
  assert.equal(calls.length, 3);
  assert.equal((await send(() => Response.json({}), false)).status, 403);
  assert.equal(calls.length, 3);
});
