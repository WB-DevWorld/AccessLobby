import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationStore } from '../src/applications.js';
import { applicationConfigurationHash, type ReviewApplicationRow } from '../src/application-reviews.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { MachineIdentityStore } from '../src/machine-identities.js';
import { OperatorError } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { PlatformApplicationStore, platformOpenLimit } from '../src/platform-applications.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const purpose = 'Asks for the sign-in of each new shop.';

async function fixture() {
  const { pool, close } = await openIsolatedDatabase(), dns = new Map<string, string[][]>();
  const signIn = async () => {
    const actor = { issuer: 'https://platform.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
  };
  const [owner, reviewer, stranger] = [await signIn(), await signIn(), await signIn()];
  const organizations = new OrganizationStore(pool), company = (await organizations.create(owner.id, 'Shop platform')).id, other = (await organizations.create(stranger.id, 'Other platform')).id;
  const applications = new ApplicationStore(pool, ['accesslobby-web'], async host => dns.get(host) ?? []), identities = new MachineIdentityStore(pool);
  const register = async (person = owner, organizationId = company, requestsApps = true) => (await identities.create(person.id, person.actor,
    { kind: 'service', name: `Shops ${randomUUID().slice(0, 8)}`, purpose, organizationId, days: 90, applications: [], ...(requestsApps ? { requestsApps } : {}) })).identity.id;
  const approve = async (id: string) => {
    await pool.query("UPDATE machine_identities SET status='approved',decided_by=$2,decided_at=now(),decision_reference='ticket:1',version=version+1 WHERE id=$1", [id, reviewer.id]);
    await pool.query(`INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by,status,ready_at)
      VALUES($1,'{"kty":"EC"}',$2,$3,'ready',now()-interval '1 minute')`, [id, randomUUID().replaceAll('-', '').padEnd(43, 'k'), owner.id]);
    return { identityId: id, issuedAt: now() };
  };
  return { pool, close, dns, owner, reviewer, stranger, company, other, organizations, applications, identities, register, approve, store: new PlatformApplicationStore(pool, applications) };
}
const shop = (name: string, extra = {}) => ({ clientId: `shop-${name}`, name: `Shop ${name}`, redirectUri: `https://${name}.example.test/auth/callback`,
  logoutUri: `https://${name}.example.test/`, visibility: 'hidden', admission: 'authenticated_open', ...extra });

test('a platform asks for each new shop itself; the address proof and the review stay (PLT-001)', async () => {
  const f = await fixture();
  try {
    const id = await f.register(), early = { identityId: id, issuedAt: now() };
    await assert.rejects(f.store.request(early, shop('ama')), fails(403, 'machine_access_denied'));
    const machine = await f.approve(id);
    assert.equal((await f.identities.detail(f.owner.id, f.owner.actor, id)).identity.state, 'approved', 'it works before the organization has any app');

    const asked = await f.store.request(machine, shop('ama', { description: 'Shoes and bags from Accra.' }));
    assert.equal(asked.created, true);
    assert.equal(asked.application.status, 'address_proof_needed');
    assert.equal(asked.application.addressProof.host, '_accesslobby-verify.ama.example.test');
    const again = await f.store.request(machine, shop('ama', { description: 'Shoes and bags from Accra.' }));
    assert.deepEqual([again.created, again.application], [false, asked.application], 'a lost answer can be asked for again');
    await assert.rejects(f.store.request(machine, shop('ama', { redirectUri: 'https://ama.example.test/other' })), fails(409, 'client_id_taken'));
    const row = async () => (await f.pool.query('SELECT * FROM applications WHERE client_id=$1', ['shop-ama'])).rows[0];
    assert.deepEqual([(await row()).owner_organization_id, (await row()).owner_person_id, (await row()).status], [f.company, f.owner.id, 'requested']);
    assert.equal((await f.pool.query('SELECT machine_identity_id FROM machine_app_registrations WHERE application_id=$1', [asked.application.id])).rows[0].machine_identity_id, id);

    await assert.rejects(f.store.checkAddress(machine, 'shop-ama'), fails(409, 'origin_proof_missing'));
    f.dns.set(asked.application.addressProof.host, [['other=1'], [asked.application.addressProof.value]]);
    const proved = await f.store.checkAddress(machine, 'shop-ama');
    assert.equal(proved.application.status, 'in_review');
    assert(proved.application.addressProof.verifiedAt);

    const review = async (appId: string, decision: string) => f.pool.query(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,configuration_hash,reviewer_grant_version,reviewer_person_version)
      SELECT $1,$2,$3,'ticket:2',$4,r.grant_version,p.status_version FROM persons p JOIN platform_operator_roles r ON r.person_id=p.id AND r.role='application_reviewer' WHERE p.id=$2`,
    [appId, f.reviewer.id, decision, applicationConfigurationHash((await f.pool.query<ReviewApplicationRow>('SELECT * FROM applications WHERE id=$1', [appId])).rows[0]!)]);
    await f.pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'application_reviewer','ticket:role')", [f.reviewer.id]);
    await review((await f.store.request(machine, shop('fake'))).application.id, 'rejected');
    assert.equal((await f.store.read(machine, 'shop-fake')).application.status, 'not_approved');
    await review(asked.application.id, 'approved');
    assert.equal((await f.store.read(machine, 'shop-ama')).application.status, 'activating', 'an approval alone does not let anybody sign in');
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now() WHERE id=$1", [asked.application.id]);
    assert.equal((await f.store.read(machine, 'shop-ama')).application.status, 'active');
  } finally { await f.close(); }
});

test('only a service that was approved for it can ask, only for its own organization, and a stop counts at once', async () => {
  const f = await fixture();
  try {
    const machine = await f.approve(await f.register()), plain = await f.approve(await f.register(f.owner, f.company, false)), foreign = await f.approve(await f.register(f.stranger, f.other));
    await assert.rejects(f.store.request(plain, shop('kofi')), fails(403, 'machine_access_denied'));
    await f.store.request(machine, shop('kofi'));
    for (const work of [() => f.store.read(foreign, 'shop-kofi'), () => f.store.checkAddress(foreign, 'shop-kofi'), () => f.store.read(machine, 'shop-nobody')]) await assert.rejects(work(), fails(404, 'platform_application_not_found'));
    await assert.rejects(f.store.request(foreign, shop('kofi')), fails(409, 'client_id_taken'));
    // An app a person registered is not the platform's to follow.
    await f.applications.request(f.owner.id, { ...shop('byhand'), organizationId: f.company });
    await assert.rejects(f.store.read(machine, 'shop-byhand'), fails(404, 'platform_application_not_found'));
    // The next service of the same organization carries on where an ended one stopped.
    const next = await f.approve(await f.register());
    assert.equal((await f.store.read(next, 'shop-kofi')).application.clientId, 'shop-kofi');

    for (const body of [null, [], shop('x', { organizationId: f.other }), shop('x', { platform: 'wordpress' }), { clientId: 'shop-x' }]) await assert.rejects(f.store.request(machine, body), fails(400, 'invalid_platform_application'));
    await assert.rejects(f.store.request(machine, shop('x', { logoutUri: 'https://else.example.test/' })), fails(400, 'application_origin_mismatch'));
    await assert.rejects(f.store.request(machine, shop('x', { redirectUri: 'http://x.example.test/cb' })), fails(400, 'invalid_application_url'));

    await assert.rejects(f.store.request({ ...machine, issuedAt: now() - 3600 }, shop('x')), fails(403, 'machine_access_denied'), 'a token from before the key was in place');
    await f.identities.stop(f.owner.id, f.owner.actor, machine.identityId, { confirm: true });
    for (const work of [() => f.store.request(machine, shop('late')), () => f.store.read(machine, 'shop-kofi')]) await assert.rejects(work(), fails(403, 'machine_access_denied'));
  } finally { await f.close(); }
});

test('the right is chosen at registration, for a service of an organization, and can never be added later', async () => {
  const f = await fixture();
  try {
    const base = { kind: 'service', name: 'Shops', purpose, organizationId: f.company, days: 30, applications: [], requestsApps: true };
    for (const change of [{ kind: 'ai_agent' }, { organizationId: null }, { requestsApps: 'yes' }]) await assert.rejects(f.identities.create(f.owner.id, f.owner.actor, { ...base, ...change }), fails(400, 'invalid_machine_identity'));
    const { identity } = await f.identities.create(f.owner.id, f.owner.actor, base);
    assert.equal(identity.requestsApps, true);
    const plain = await f.register(f.owner, f.company, false);
    assert.equal((await f.identities.detail(f.owner.id, f.owner.actor, plain)).identity.requestsApps, false);
    await f.approve(plain);
    await assert.rejects(f.pool.query('INSERT INTO machine_app_requesters(machine_identity_id) VALUES($1)', [plain]), /still waits for approval/);
    await assert.rejects(f.pool.query('UPDATE machine_app_requesters SET created_at=now()'), /append-only/);
  } finally { await f.close(); }
});

test('a platform keeps at most 20 open requests, also when it asks for many at once', async () => {
  const f = await fixture();
  try {
    const machine = await f.approve(await f.register());
    const results = await Promise.allSettled(Array.from({ length: platformOpenLimit + 3 }, (_, index) => f.store.request(machine, shop(`many${index}`))));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, platformOpenLimit);
    for (const result of results) if (result.status === 'rejected') assert(fails(429, 'too_many_application_requests')(result.reason));
  } finally { await f.close(); }
});
