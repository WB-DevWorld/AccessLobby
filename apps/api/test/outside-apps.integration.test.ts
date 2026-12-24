import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationStore } from '../src/applications.js';
import { ApplicationSuspensionStore } from '../src/application-suspension.js';
import { companyTerms } from '../src/company-checks.js';
import { ExternalAdmission } from '../src/external-admission.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { OutsideAppStore } from '../src/outside-apps.js';
import { proofHost, proofValue } from '../src/origin-proof.js';
import { SharingPermissionStore } from '../src/sharing-permissions.js';
import { recordFixtureApproval } from './application-review-fixture.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async (...roles: string[]) => {
    const actor = { issuer: 'https://outside.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
    for (const role of roles) await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test:outside')", [id, role]);
    return { actor, id };
  };
  const [owner, reviewer, operator, insider] = [await signIn(), await signIn('application_reviewer'), await signIn('application_operator'), await signIn('application_reviewer', 'application_operator')];
  const organizations = new OrganizationStore(pool), company = await organizations.create(owner.id, 'Outside Shop Ltd');
  await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [company.id, insider.id]);
  const names = new Map<string, string>(), operators = new OperatorStore(pool);
  const store = new OutsideAppStore(pool, operators, async host => { const value = names.get(host); return value ? [[value]] : []; });
  const { id: app } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'outside-shop', name: 'Outside Shop', redirectUri: 'https://shop.example.test/callback',
    logoutUri: 'https://shop.example.test/', visibility: 'hidden', admission: 'authenticated_open', organizationId: company.id });
  const { origin_challenge: challenge } = (await pool.query<{ origin_challenge: string }>('SELECT origin_challenge FROM applications WHERE id=$1', [app])).rows[0]!;
  const host = proofHost('https://shop.example.test/callback');
  const prove = async () => { names.set(host, proofValue(challenge)); await pool.query('UPDATE applications SET origin_verified_at=now(),origin_verified_host=$2 WHERE id=$1', [app, host]); };
  const entry = async () => (await store.queue(reviewer.id, reviewer.actor)).apps.find(item => item.id === app);
  const decide = async (who: typeof owner, decision: string, over: Record<string, unknown> = {}) =>
    store.decideApp(who.id, app, { decision, expectedVersion: (await entry())?.version ?? '0', reference: 'ticket:7', ...over }, who.actor);
  const sharing = new SharingPermissionStore(pool, operators);
  const check = async () => {
    await store.submit(owner.id, owner.actor, company.id, { legalName: 'Outside Shop Limited', website: 'shop.example.test', privacyNoticeUrl: 'https://shop.example.test/privacy', privacyContact: 'privacy@shop.example.test', acceptedTerms: companyTerms.version });
    await store.review(reviewer.id, (await store.queue(reviewer.id, reviewer.actor)).checks[0]!.id, { decision: 'approved', reference: 'ticket:1' }, reviewer.actor);
  };
  const ask = async () => {
    const { id } = await sharing.propose(owner.id, owner.actor, app, { purposeCode: 'sign_in', purpose: 'Sign you in to your own account.', name: 'none', email: 'none', work: 'none', neededReason: null });
    await sharing.review(reviewer.id, id, { decision: 'approved', reference: 'ticket:2' }, reviewer.actor);
  };
  return { pool, close, owner, reviewer, operator, insider, company, names, host, store, app, prove, entry, decide, check, ask, operators };
}

test('an outside app opens only after a review, a checked company, an approved request and a proven domain (EXT-003)', live, async () => {
  const f = await fixture(), admission = new ExternalAdmission(f.pool);
  try {
    await f.prove();
    await assert.rejects(f.decide(f.reviewer, 'accept'), fails(409, 'application_review_required'));
    await recordFixtureApproval(f.pool, f.app, 'review:1');
    assert.equal((await f.entry())!.state, 'offered');
    await assert.rejects(f.decide(f.operator, 'accept'), fails(403, 'operator_access_denied'));
    await assert.rejects(f.decide(f.insider, 'accept'), fails(403, 'independent_reviewer_required'));
    await assert.rejects(f.decide(f.operator, 'activate'), fails(409, 'outside_app_unavailable'));
    await f.decide(f.reviewer, 'accept');
    assert.deepEqual([(await f.entry())!.state, (await f.entry())!.missing], ['accepted', ['company_check', 'sign_in_request']]);
    // Its company has a place for private IDs before anyone signs in.
    assert.equal((await f.pool.query('SELECT 1 FROM external_space_applications WHERE application_id=$1', [f.app])).rowCount, 1);

    await assert.rejects(f.decide(f.operator, 'activate'), fails(409, 'company_check_required'));
    await f.check();
    await assert.rejects(f.decide(f.operator, 'activate'), fails(409, 'sign_in_request_required'));
    await f.ask();
    assert.deepEqual((await f.entry())!.missing, []);
    await assert.rejects(f.decide(f.reviewer, 'activate'), fails(403, 'operator_access_denied'));
    await assert.rejects(f.decide(f.insider, 'activate'), fails(403, 'independent_reviewer_required'));
    // The domain is asked again at that moment, not taken from the record.
    f.names.delete(f.host);
    await assert.rejects(f.decide(f.operator, 'activate'), fails(409, 'origin_proof_required'));
    await f.prove();
    await assert.rejects(f.decide(f.operator, 'activate', { expectedVersion: '0' }), fails(409, 'stale_outside_app_decision'));
    assert.equal(await admission.client('outside-shop'), undefined);
    await f.decide(f.operator, 'activate');
    assert.equal((await admission.client('outside-shop'))?.applicationId, f.app);
    assert.equal((await f.entry())!.state, 'active');
    await assert.rejects(f.decide(f.reviewer, 'return'), fails(409, 'outside_app_unavailable'));
    // It is still no app of AccessLobby's own family.
    assert.equal(await new ApplicationStore(f.pool, []).allowedClient('outside-shop'), false);
    assert.deepEqual((await f.pool.query("SELECT action,reference FROM operator_audit_events WHERE action LIKE 'application.outside%' ORDER BY id")).rows,
      [{ action: 'application.outside_accepted', reference: 'ticket:7' }, { action: 'application.outside_activated', reference: 'ticket:7' }]);

    const controls = new ApplicationSuspensionStore(f.pool, f.operators), detail = await controls.detail(f.operator.id, f.app, f.operator.actor);
    assert.equal(detail.canSuspend, true);
    await controls.suspend(f.operator.id, f.app, { expectedStatus: 'active', expectedVersion: detail.application.version, confirmationClientId: 'outside-shop', reference: 'ticket:9' }, f.operator.actor);
    assert.equal(await admission.client('outside-shop'), undefined);
    assert.equal(await f.entry(), undefined);
  } finally { await f.close(); }
});

test('an accepted app can go back to its company to be corrected, and must be reviewed again if it changed', live, async () => {
  const f = await fixture();
  try {
    await f.prove(); await recordFixtureApproval(f.pool, f.app, 'review:1');
    await f.decide(f.reviewer, 'accept');
    await f.decide(f.reviewer, 'return');
    assert.equal((await f.entry())!.state, 'offered');
    await f.pool.query("UPDATE applications SET redirect_uri='https://shop.example.test/other' WHERE id=$1", [f.app]);
    await assert.rejects(f.decide(f.reviewer, 'accept'), fails(409, 'application_review_required'));
    for (const bad of [{ decision: 'open' }, { reference: 'x' }, { expectedVersion: 'latest' }, { force: true }]) await assert.rejects(f.decide(f.reviewer, 'accept', bad), fails(400, 'invalid_outside_app_decision'), JSON.stringify(bad));
    await f.pool.query('UPDATE applications SET owner_organization_id=NULL WHERE id=$1', [f.app]);
    await assert.rejects(f.decide(f.reviewer, 'accept'), fails(409, 'organization_owner_required'));
  } finally { await f.close(); }
});
