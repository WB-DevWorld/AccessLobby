import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationStore } from '../src/applications.js';
import { CompanyCheckStore, companyTerms, parseCompanyCheck } from '../src/company-checks.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const check = (over: Record<string, unknown> = {}) => ({ legalName: 'Outside Shop Limited', website: 'shop.example', privacyNoticeUrl: 'https://www.shop.example/privacy',
  privacyContact: 'privacy@shop.example', acceptedTerms: companyTerms.version, ...over });

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async (role?: string) => {
    const actor = { issuer: 'https://checks.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
    if (role) await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test:checks')", [id, role]);
    return { actor, id };
  };
  const [owner, member, stranger, reviewer] = [await signIn(), await signIn(), await signIn(), await signIn('application_reviewer')];
  const company = await new OrganizationStore(pool).create(owner.id, 'Outside Shop');
  await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [company.id, member.id]);
  const { id: app } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'outside-shop', name: 'Outside shop', redirectUri: 'https://app.shop.example/callback',
    logoutUri: 'https://app.shop.example/', visibility: 'discoverable', admission: 'authenticated_open', organizationId: company.id });
  await pool.query("UPDATE applications SET trust_class='external' WHERE id=$1", [app]);
  const prove = (host: string | null) => pool.query('UPDATE applications SET origin_verified_at=CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,origin_verified_host=$2 WHERE id=$1', [app, host]);
  const store = new CompanyCheckStore(pool, new OperatorStore(pool));
  const state = async () => (await store.company(owner.id, owner.actor, company.id)).state;
  const waiting = async () => (await store.queue(reviewer.id, reviewer.actor)).checks[0]!;
  return { pool, close, owner, member, stranger, reviewer, company, app, prove, store, state, waiting };
}

test('a declaration needs a real website, a privacy notice on it, a contact and the current terms', () => {
  assert.equal(parseCompanyCheck(check({ website: ' Shop.Example ' })).website, 'shop.example');
  for (const [bad, code] of [[{ legalName: 'x' }, 'invalid_legal_name'], [{ legalName: 'Shop\u202E Ltd' }, 'invalid_legal_name'], [{ website: 'https://shop.example' }, 'invalid_website'], [{ website: 'localhost' }, 'invalid_website'],
    [{ website: 'shop.example%' }, 'invalid_website'], [{ privacyNoticeUrl: 'http://shop.example/privacy' }, 'invalid_privacy_notice'], [{ privacyNoticeUrl: 'https://evilshop.example/privacy' }, 'invalid_privacy_notice'],
    [{ privacyNoticeUrl: 'https://user:x@shop.example/' }, 'invalid_privacy_notice'], [{ privacyContact: 'privacy' }, 'invalid_privacy_contact'], [{ extra: 1 }, 'invalid_company_check']] as const) {
    assert.throws(() => parseCompanyCheck(check(bad)), fails(400, code), JSON.stringify(bad));
  }
  assert.throws(() => parseCompanyCheck(check({ acceptedTerms: 'older' })), fails(409, 'company_terms_changed'));
});

test('only the company\'s managers declare, and only an outside reviewer decides, after the website is proven', async () => {
  const f = await fixture();
  try {
    assert.equal(await f.state(), 'not_started');
    for (const person of [f.member, f.stranger, f.reviewer]) {
      await assert.rejects(f.store.company(person.id, person.actor, f.company.id), fails(404, 'organization_not_found'));
      await assert.rejects(f.store.submit(person.id, person.actor, f.company.id, check()), fails(404, 'organization_not_found'));
    }
    const both = await Promise.allSettled([1, 2].map(() => f.store.submit(f.owner.id, f.owner.actor, f.company.id, check())));
    assert.deepEqual(both.map(item => item.status).sort(), ['fulfilled', 'rejected'], 'Two clicks at once leave one declaration');
    assert.equal(await f.state(), 'waiting');
    const { id, websiteProven } = await f.waiting(), approve = { decision: 'approved', reference: 'ticket:1' };
    assert.equal(websiteProven, false);
    await assert.rejects(f.store.review(f.reviewer.id, id, approve, f.reviewer.actor), fails(409, 'website_unproven'));
    // Not a look-alike, only the website itself or an address under it.
    await f.prove('evilshop.example');
    await assert.rejects(f.store.review(f.reviewer.id, id, approve, f.reviewer.actor), fails(409, 'website_unproven'));
    await f.prove('app.shop.example');
    await f.pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) SELECT unnest($1::uuid[]),'application_reviewer','test:checks'", [[f.owner.id, f.member.id]]);
    for (const person of [f.owner, f.member]) await assert.rejects(f.store.review(person.id, id, approve, person.actor), fails(403, 'independent_reviewer_required'));
    await assert.rejects(f.store.queue(f.stranger.id, f.stranger.actor), fails(403, 'operator_access_denied'));
    assert.equal((await f.store.review(f.reviewer.id, id, approve, f.reviewer.actor)).changed, true);
    assert.equal((await f.store.review(f.reviewer.id, id, approve, f.reviewer.actor)).changed, false);
    const page = await f.store.company(f.owner.id, f.owner.actor, f.company.id);
    assert.deepEqual([page.state, page.approved?.legalName, page.applications.map(app => app.provenHost)], ['complete', 'Outside Shop Limited', ['app.shop.example']]);
    assert(!JSON.stringify(page).includes(f.reviewer.id), 'The reviewer is not named to the company');
    const saved = (await f.pool.query('SELECT terms_text FROM company_checks')).rows[0];
    assert.equal(saved.terms_text, companyTerms.lines.join('\n'));
    await assert.rejects(f.pool.query("UPDATE company_checks SET legal_name='Other Ltd'"), /cannot change/);
    await assert.rejects(f.pool.query('DELETE FROM company_checks'), /never deleted|permission denied/);
    assert.equal((await f.pool.query("SELECT 1 FROM operator_audit_events WHERE action='operator.company_check_approved' AND target_id=$1", [f.company.id])).rowCount, 1);
  } finally { await f.close(); }
});

test('an approval lasts a year, and stops counting when the website or the terms change', async () => {
  const f = await fixture();
  try {
    await f.prove('shop.example');
    const submit = (over = {}) => f.store.submit(f.owner.id, f.owner.actor, f.company.id, check(over));
    const decide = async (decision: string) => f.store.review(f.reviewer.id, (await f.waiting()).id, { decision, reference: 'ticket:2' }, f.reviewer.actor);
    await submit(); await decide('rejected');
    assert.equal(await f.state(), 'not_approved');
    await submit(); await decide('approved');
    assert.equal(await f.state(), 'complete');
    await f.prove(null);
    assert.equal(await f.state(), 'website_unproven');
    await f.prove('shop.example');
    // A new declaration does not interrupt the approved one, whatever is decided.
    await submit({ legalName: 'Renamed Shop Limited' });
    assert.equal(await f.state(), 'complete');
    await decide('rejected');
    assert.equal(await f.state(), 'complete');
    await f.pool.query('ALTER TABLE company_checks DISABLE TRIGGER company_checks_guard');
    await f.pool.query("UPDATE company_checks SET terms_version='2025-old' WHERE status='approved'");
    assert.equal(await f.state(), 'terms_changed');
    await f.pool.query("UPDATE company_checks SET terms_version=$1,decided_at=now()-interval '366 days',confirm_by=now()-interval '1 day' WHERE status='approved'", [companyTerms.version]);
    assert.equal(await f.state(), 'confirm_again');
    await submit(); await decide('approved');
    assert.equal(await f.state(), 'complete');
    // Reviewers see it in its last 60 days, until the company sends its details again (CNS-007).
    const ending = async () => (await f.store.queue(f.reviewer.id, f.reviewer.actor)).ending;
    const endsIn = (days: number) => f.pool.query("UPDATE company_checks SET decided_at=now()+make_interval(days=>$1::int-365),confirm_by=now()+make_interval(days=>$1::int) WHERE status='approved' AND version=(SELECT max(version) FROM company_checks)", [days]);
    assert.deepEqual(await ending(), []);
    await endsIn(61); assert.deepEqual(await ending(), []);
    await endsIn(59); assert.deepEqual((await ending()).map(item => item.organization), [{ id: f.company.id, name: 'Outside Shop' }]);
    await submit(); assert.deepEqual(await ending(), []);
  } finally { await f.close(); }
});
