import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AccountExportStore } from '../src/account-export.js';
import { CompanyCheckStore, companyTerms } from '../src/company-checks.js';
import { ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { defaultSharingLimits, outsideAppsEnabled, parseSharingRequest, permissionWording, SharingPermissionStore } from '../src/sharing-permissions.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const request = (over: Record<string, unknown> = {}) => ({ purposeCode: 'orders', purpose: 'Send you news about your own orders.', name: 'optional', email: 'needed', work: 'none',
  neededReason: 'Order updates are sent by email.', ...over });

/** `open` lifts, in this throwaway schema only, the rule that no outside app can be active. */
async function fixture(open = true) {
  const { pool, close } = await openIsolatedDatabase();
  const issuer = 'https://sharing.fixture.invalid/realms/owned';
  const signIn = async (role?: string) => {
    const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
    if (role) await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test:sharing')", [id, role]);
    return { actor, id };
  };
  const [owner, person, other, reviewer] = [await signIn(), await signIn(), await signIn(), await signIn('application_reviewer')];
  const company = await new OrganizationStore(pool).create(owner.id, 'Outside Shop Ltd');
  if (open) await pool.query(`DO $$ DECLARE c text; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='applications'::regclass
    AND pg_get_constraintdef(oid) LIKE '%first_party%activated_at%' LOOP EXECUTE format('ALTER TABLE applications DROP CONSTRAINT %I',c); END LOOP; END $$`);
  const app = async (clientId: string) => {
    const { id } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId, name: `App ${clientId}`, redirectUri: `https://${clientId}.example.test/callback`,
      logoutUri: `https://${clientId}.example.test/`, visibility: 'discoverable', admission: 'authenticated_open', organizationId: company.id });
    await pool.query("UPDATE applications SET trust_class='external',origin_verified_at=now(),origin_verified_host=$2 WHERE id=$1", [id, `${clientId}.example.test`]);
    if (open) await pool.query("UPDATE applications SET status='active',activated_at=now() WHERE id=$1", [id]);
    return id;
  };
  const store = new SharingPermissionStore(pool, new OperatorStore(pool));
  const checks = new CompanyCheckStore(pool, new OperatorStore(pool));
  const check = async (who = owner, organizationId = company.id) => {
    await checks.submit(who.id, who.actor, organizationId, { legalName: 'Outside Shop Limited', website: 'example.test', privacyNoticeUrl: 'https://example.test/privacy',
      privacyContact: 'privacy@example.test', acceptedTerms: companyTerms.version });
    const { checks: waiting } = await checks.queue(reviewer.id, reviewer.actor);
    await checks.review(reviewer.id, waiting[0]!.id, { decision: 'approved', reference: 'ticket:0' }, reviewer.actor);
  };
  const approve = async (applicationId: string, over = {}) => {
    if (!(await pool.query('SELECT 1 FROM company_checks')).rowCount) await check();
    const proposed = await store.propose(owner.id, owner.actor, applicationId, request(over));
    await store.review(reviewer.id, proposed.id, { decision: 'approved', reference: 'ticket:1' }, reviewer.actor);
    return proposed.id;
  };
  const answer = async (who: typeof person, applicationId: string, choice: 'allowed' | 'refused', name = false, email = choice === 'allowed') => {
    const screen = await store.screen(who.id, who.actor, applicationId, 'orders');
    return store.decide(who.id, who.actor, applicationId, 'orders', { requestId: screen.requestId, wordingHash: screen.wordingHash, choice, name, email, organizationId: null });
  };
  return { check, checks, pool, close, owner, person, other, reviewer, company, app, store, approve, answer };
}

test('a request states one purpose, and anything needed has a reason', () => {
  assert.equal(parseSharingRequest(request()).email, 'needed');
  for (const bad of [{ neededReason: null }, { email: 'optional' }, { email: 'always' }, { purpose: 'short' }, { purpose: 'Orders\u202E and more' }, { purposeCode: 'Orders!' }, { phone: 'needed' }]) {
    assert.throws(() => parseSharingRequest(request(bad)), fails(400, 'invalid_sharing_request'), JSON.stringify(bad));
  }
});

test('AccessLobby writes the screen: company, website, items, purpose, time limit and how to stop', () => {
  const facts = { company: 'Outside Shop Ltd', app: 'Shop', website: 'shop.example.test', purpose: 'Send order news.', name: 'optional', email: 'needed' } as const;
  const text = permissionWording(facts, defaultSharingLimits);
  for (const part of ['Outside Shop Ltd', 'shop.example.test', 'Send order news.', 'Your name (optional', 'Your email address (needed', '365 days', '180 days', 'stop this at any time', 'never why', 'not permission for marketing']) assert(text.includes(part), part);
  assert(!text.includes('same private ID'));
  assert(permissionWording({ ...facts, sharedWith: ['Shop Reviews'] }, defaultSharingLimits).includes('same private ID: Shop Reviews.'));
  const minimal = permissionWording({ ...facts, name: 'none', email: 'none' }, defaultSharingLimits);
  assert(minimal.includes('It asks for nothing else.') && !minimal.includes('email address'));
});

test('only the exact word true opens the routes', () => {
  for (const value of [undefined, '', 'TRUE', '1', 'yes', ' true']) assert.equal(outsideAppsEnabled(value ?? ''), false);
  assert.equal(outsideAppsEnabled('true'), true);
});

test('while AccessLobby is closed to outside companies, nobody can be asked and nothing is released', async () => {
  const f = await fixture(false);
  try {
    const app = await f.app('closed-app');
    await f.approve(app);
    await assert.rejects(f.pool.query("UPDATE applications SET status='active',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app]), /violates check constraint/);
    await assert.rejects(f.store.screen(f.person.id, f.person.actor, app, 'orders'), fails(404, 'sharing_request_not_found'));
    assert.deepEqual(await f.store.release(f.person.id, app, 'orders'), { state: 'not_asked', name: false, email: false, work: null });
    // AccessLobby's own apps never use this.
    await f.pool.query("UPDATE applications SET trust_class='unreviewed' WHERE id=$1", [app]);
    await assert.rejects(f.store.propose(f.owner.id, f.owner.actor, app, request({ purposeCode: 'other' })), fails(409, 'sharing_not_available'));
  } finally { await f.close(); }
});

test('only the company asks, only an outside reviewer approves, and an approved request is never edited', async () => {
  const f = await fixture();
  try {
    const app = await f.app('review-app');
    await assert.rejects(f.store.propose(f.other.id, f.other.actor, app, request()), fails(404, 'application_not_found'));
    await f.check();
    const { id } = await f.store.propose(f.owner.id, f.owner.actor, app, request());
    await assert.rejects(f.store.propose(f.owner.id, f.owner.actor, app, request()), fails(409, 'sharing_request_open'));
    await assert.rejects(f.store.screen(f.person.id, f.person.actor, app, 'orders'), fails(404, 'sharing_request_not_found'));
    await f.pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'application_reviewer','test:sharing')", [f.owner.id]);
    const body = { decision: 'approved', reference: 'ticket:7' };
    await assert.rejects(f.store.review(f.owner.id, id, body, f.owner.actor), fails(403, 'independent_reviewer_required'));
    await assert.rejects(f.store.review(f.person.id, id, body, f.person.actor), fails(403, 'operator_access_denied'));
    assert.equal((await f.store.review(f.reviewer.id, id, body, f.reviewer.actor)).changed, true);
    assert.equal((await f.store.review(f.reviewer.id, id, body, f.reviewer.actor)).changed, false);
    await assert.rejects(f.store.review(f.reviewer.id, id, { ...body, decision: 'rejected' }, f.reviewer.actor), fails(409, 'sharing_request_closed'));
    await assert.rejects(f.pool.query("UPDATE sharing_requests SET email_need='optional',needed_reason=NULL WHERE id=$1", [id]), /cannot change/);
    assert.equal((await f.pool.query("SELECT 1 FROM operator_audit_events WHERE action='application.sharing_approved' AND target_id=$1", [app])).rowCount, 1);
  } finally { await f.close(); }
});

test('a person decides on the exact words shown, for their own account only', async () => {
  const f = await fixture();
  try {
    const app = await f.app('choice-app');
    await f.approve(app);
    const screen = await f.store.screen(f.person.id, f.person.actor, app, 'orders');
    assert.equal(screen.state, 'not_asked');
    assert(screen.wording.startsWith('Outside Shop Limited asks'), 'The checked legal name is shown');
    assert.equal(screen.privacyNoticeUrl, 'https://example.test/privacy');
    const body = { requestId: screen.requestId, wordingHash: screen.wordingHash, choice: 'allowed', name: false, email: true, organizationId: null };
    await assert.rejects(f.store.decide(f.person.id, f.person.actor, app, 'orders', { ...body, email: false }), fails(400, 'needed_item_missing'));
    await assert.rejects(f.store.decide(f.person.id, f.person.actor, app, 'orders', { ...body, choice: 'refused' }), fails(400, 'invalid_sharing_decision'));
    await assert.rejects(f.store.decide(f.person.id, f.person.actor, app, 'orders', { ...body, wordingHash: '0'.repeat(64) }), fails(409, 'sharing_request_changed'));
    await assert.rejects(f.store.decide(f.other.id, f.person.actor, app, 'orders', body), fails(401, 'account_session_unauthorized'));
    await assert.rejects(f.store.decide(f.person.id, { ...f.person.actor, client: 'choice-app' }, app, 'orders', body), fails(401, 'account_session_unauthorized'));
    // Two clicks at once leave one record.
    const both = await Promise.all([1, 2].map(() => f.store.decide(f.person.id, f.person.actor, app, 'orders', body)));
    assert.deepEqual(both.map(item => item.changed).sort(), [false, true]);
    const saved = (await f.pool.query('SELECT * FROM sharing_decisions')).rows;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].wording, screen.wording);
    for (const sql of ["UPDATE sharing_decisions SET share_name=true", 'DELETE FROM sharing_decisions', 'TRUNCATE sharing_decisions CASCADE']) {
      await assert.rejects(f.pool.query(sql), /append-only|permission denied/);
    }
    assert.equal((await f.store.mine(f.other.id, f.other.actor)).permissions.length, 0);
    const exported = await new AccountExportStore(f.pool).export(f.person.id, f.person.actor);
    assert.deepEqual(exported.sharingDecisions.map(item => [item.choice, item.sharedEmail, item.wordingShown]), [['allowed', true, screen.wording]]);
  } finally { await f.close(); }
});

test('stopping works at once and always; agreeing again starts from nothing chosen', async () => {
  const f = await fixture();
  try {
    const app = await f.app('stop-app');
    await f.approve(app);
    await f.answer(f.person, app, 'allowed', true);
    assert.deepEqual(await f.store.release(f.person.id, app, 'orders'), { state: 'allowed', name: true, email: true, work: null });
    // Also while the app is suspended.
    await f.pool.query("UPDATE applications SET status='suspended' WHERE id=$1", [app]);
    assert.equal((await f.store.release(f.person.id, app, 'orders')).state, 'app_unavailable');
    assert.equal((await f.store.withdraw(f.person.id, f.person.actor, app, 'orders')).changed, true);
    assert.equal((await f.store.withdraw(f.person.id, f.person.actor, app, 'orders')).changed, false);
    await f.pool.query("UPDATE applications SET status='active' WHERE id=$1", [app]);
    assert.deepEqual(await f.store.release(f.person.id, app, 'orders'), { state: 'withdrawn', name: false, email: false, work: null });
    await f.answer(f.person, app, 'allowed');
    assert.deepEqual(await f.store.release(f.person.id, app, 'orders'), { state: 'allowed', name: false, email: true, work: null });
    await f.answer(f.person, app, 'refused');
    assert.equal((await f.store.release(f.person.id, app, 'orders')).state, 'refused');
    await assert.rejects(f.store.withdraw(f.other.id, f.other.actor, app, 'orders'), fails(404, 'sharing_permission_not_found'));
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.person.id]);
    await assert.rejects(f.store.release(f.person.id, app, 'orders'), fails(403, 'identity_suspended'));
  } finally { await f.close(); }
});

test('a new version, a new owner, 12 months or 180 unused days each need a new answer', async () => {
  const f = await fixture();
  try {
    const app = await f.app('renew-app');
    await f.approve(app);
    await f.answer(f.person, app, 'allowed');
    const state = async () => (await f.store.release(f.person.id, app, 'orders')).state;
    assert.equal(await state(), 'allowed');
    // A proposed or refused version changes nothing; an approved one does.
    const next = await f.store.propose(f.owner.id, f.owner.actor, app, request({ name: 'needed', neededReason: 'Orders are packed by name and sent by email.' }));
    assert.equal(await state(), 'allowed');
    await f.store.review(f.reviewer.id, next.id, { decision: 'approved', reference: 'ticket:2' }, f.reviewer.actor);
    assert.equal(await state(), 'request_changed');
    await f.answer(f.person, app, 'allowed', true);
    assert.equal(await state(), 'allowed');

    await f.pool.query("UPDATE sharing_uses SET last_used_at=now()-interval '181 days'");
    assert.equal(await state(), 'allowed', 'A recent answer counts as use');
    const aged = async (decided: string, used: string) => {
      const version = (await f.pool.query('SELECT max(version)+1 AS next FROM sharing_decisions')).rows[0].next;
      await f.pool.query(`INSERT INTO sharing_decisions(person_id,application_id,purpose_code,version,request_id,choice,share_name,share_email,wording,language,decided_at,ask_again_at)
        VALUES($1,$2,'orders',$3,$4,'allowed',true,true,'x','en',now()-$5::interval,now()-$5::interval+interval '365 days')`, [f.person.id, app, version, next.id, decided]);
      await f.pool.query('UPDATE sharing_uses SET last_used_at=now()-$1::interval', [used]);
      return state();
    };
    assert.equal(await aged('300 days', '181 days'), 'confirm_again');
    assert.equal(await aged('300 days', '10 days'), 'allowed');
    assert.equal(await aged('366 days', '1 day'), 'confirm_again');
    await f.answer(f.person, app, 'allowed', true);
    assert.equal(await state(), 'allowed');

    // The company's check runs out: nothing is shared until it is done again.
    await f.pool.query('ALTER TABLE company_checks DISABLE TRIGGER company_checks_guard');
    await f.pool.query("UPDATE company_checks SET decided_at=now()-interval '366 days',confirm_by=now()-interval '1 day'");
    assert.equal(await state(), 'app_unavailable');
    await f.check();
    assert.equal(await state(), 'allowed');

    const buyer = await new OrganizationStore(f.pool).create(f.other.id, 'New Owner Ltd');
    await f.pool.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [app, buyer.id]);
    assert.equal(await state(), 'app_unavailable');
    await f.check(f.other, buyer.id);
    assert.equal(await state(), 'request_changed');
    await assert.rejects(f.store.screen(f.person.id, f.person.actor, app, 'orders'), fails(404, 'sharing_request_not_found'));
  } finally { await f.close(); }
});
