import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AccountExportStore } from '../src/account-export.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { AdminMachineIdentityStore, MachineIdentityStore, machineIdentityMaxOpen, parseMachineIdentityRequest } from '../src/machine-identities.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) =>
  (error instanceof OperatorError || error instanceof ApplicationError) && error.status === status && error.code === code;

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const issuer = 'https://machines.fixture.invalid/realms/owned';
  const signIn = async (role?: string) => {
    const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
    if (role) await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test:machines')", [id, role]);
    return { actor, id };
  };
  const [owner, administrator, member, stranger] = [await signIn(), await signIn(), await signIn(), await signIn()];
  const [reviewer, operator] = [await signIn('application_reviewer'), await signIn('application_operator')];
  const organizations = new OrganizationStore(pool);
  const organization = await organizations.create(owner.id, 'Agents test company');
  await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    VALUES($1,$2,'administrator','active'),($1,$3,'member','active')`, [organization.id, administrator.id, member.id]);
  const app = async (clientId: string, person: string, organizationId?: string) => {
    const created = await new ApplicationStore(pool, ['accesslobby-web']).request(person, { clientId, name: `App ${clientId}`,
      redirectUri: `https://${clientId}.example.test/callback`, logoutUri: `https://${clientId}.example.test/`, visibility: 'discoverable',
      admission: 'authenticated_open', ...(organizationId ? { organizationId } : {}) });
    await pool.query(`UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),
      origin_verified_host=$2,review_reference='test:machines' WHERE id=$1`, [created.id, `${clientId}.example.test`]);
    return created.id;
  };
  const companyApp = await app('company-app', owner.id, organization.id), personalApp = await app('personal-app', owner.id),
    strangerApp = await app('stranger-app', stranger.id);
  const request = (over: Record<string, unknown> = {}) => ({ kind: 'ai_agent', name: 'Report writer', purpose: 'Writes the weekly sales report.',
    organizationId: organization.id, days: 90, applications: [{ id: companyApp, access: 'read' }], ...over });
  return { pool, close, owner, administrator, member, stranger, reviewer, operator, organizations, organization, companyApp, personalApp, strangerApp,
    request, store: new MachineIdentityStore(pool), admin: new AdminMachineIdentityStore(pool, new OperatorStore(pool)) };
}
const state = async (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
  (await f.admin.list(f.operator.id, { status: 'approved' }, f.operator.actor)).identities.find(item => item.id === id)?.state;

test('a request must be complete, bounded and free of hidden characters', () => {
  const good = { kind: 'service', name: ' Nightly sync ', purpose: 'Copies orders every night.', organizationId: null, days: 365,
    applications: [{ id: randomUUID(), access: 'write' }] };
  assert.equal(parseMachineIdentityRequest(good).name, 'Nightly sync');
  for (const bad of [{ kind: 'person' }, { name: 'x' }, { name: 'Pay\u202Eroll' }, { purpose: 'short' }, { days: 0 }, { days: 366 }, { days: 1.5 },
    { organizationId: 'x' }, { applications: [] }, { applications: [good.applications[0], good.applications[0]] },
    { applications: [{ id: randomUUID(), access: 'admin' }] }, { secret: 'x' }]) {
    assert.throws(() => parseMachineIdentityRequest({ ...good, ...bad }), fails(400, 'invalid_machine_identity'), JSON.stringify(bad));
  }
  assert.throws(() => parseMachineIdentityRequest(null), fails(400, 'invalid_machine_identity'));
});

test('only the owner\'s current managers register, see and stop an identity, for apps of the same owner', async () => {
  const f = await fixture();
  try {
    const { identity } = await f.store.create(f.owner.id, f.owner.actor, f.request());
    assert.equal(identity.state, 'requested');
    assert.deepEqual(identity.owner, { type: 'organization', id: f.organization.id, name: 'Agents test company' });
    assert.deepEqual(identity.applications.map(item => [item.id, item.access, item.available]), [[f.companyApp, 'read', true]]);
    assert.equal((await f.store.identities(f.administrator.id, f.administrator.actor)).identities.length, 1);
    const owners = async (person: typeof f.owner) => (await f.store.identities(person.id, person.actor)).owners.map(item => [item.organizationId, item.applications.map(app => app.id)]);
    assert.deepEqual(await owners(f.owner), [[null, [f.personalApp]], [f.organization.id, [f.companyApp]]]);
    assert.deepEqual(await owners(f.administrator), [[null, []], [f.organization.id, [f.companyApp]]]);
    assert.deepEqual(await owners(f.member), [[null, []]]);

    for (const person of [f.member, f.stranger]) {
      assert.equal((await f.store.identities(person.id, person.actor)).identities.length, 0);
      await assert.rejects(f.store.detail(person.id, person.actor, identity.id), fails(404, 'machine_identity_not_found'));
      await assert.rejects(f.store.stop(person.id, person.actor, identity.id, { confirm: true }), fails(404, 'machine_identity_not_found'));
      await assert.rejects(f.store.create(person.id, person.actor, f.request({ name: 'Other' })), fails(404, 'organization_not_found'));
    }
    // Someone else's app, and the same person's app under another owner, are refused.
    for (const id of [f.strangerApp, f.personalApp]) {
      await assert.rejects(f.store.create(f.owner.id, f.owner.actor, f.request({ name: 'Other', applications: [{ id, access: 'read' }] })), fails(409, 'machine_identity_app_unavailable'));
    }
    await assert.rejects(f.store.create(f.owner.id, f.owner.actor, f.request({ name: 'REPORT writer' })), fails(409, 'machine_identity_name_in_use'));
    await assert.rejects(f.store.create(f.owner.id, { ...f.owner.actor, client: 'company-app' }, f.request({ name: 'Other' })), fails(403, 'first_party_only'));
    await assert.rejects(f.store.identities(f.stranger.id, f.owner.actor), fails(401, 'account_session_unauthorized'));

    const personal = await f.store.create(f.owner.id, f.owner.actor, f.request({ organizationId: null, applications: [{ id: f.personalApp, access: 'write' }] }));
    assert.deepEqual(personal.identity.owner, { type: 'person', id: f.owner.id });
    await assert.rejects(f.store.detail(f.administrator.id, f.administrator.actor, personal.identity.id), fails(404, 'machine_identity_not_found'));

    const exported = await new AccountExportStore(f.pool).export(f.owner.id, f.owner.actor);
    assert.deepEqual(exported.servicesAndAgents.map(item => [item.name, item.organizationId, item.youAreResponsible]),
      [['Report writer', f.organization.id, true], ['Report writer', null, true]]);
  } finally { await f.close(); }
});

test('an identity works only after an uninvolved reviewer approves it, and stopping is final', async () => {
  const f = await fixture();
  try {
    const { identity } = await f.store.create(f.owner.id, f.owner.actor, f.request());
    const decision = { decision: 'approved', reference: 'ticket:1', expectedVersion: 1 };
    await assert.rejects(f.admin.decide(f.operator.id, identity.id, decision, f.operator.actor), fails(403, 'operator_access_denied'));
    // A reviewer who is any kind of member of the owning organization is not independent.
    await f.pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) SELECT id,'application_reviewer','test:machines' FROM unnest($1::uuid[]) id", [[f.owner.id, f.member.id]]);
    for (const person of [f.owner, f.member]) {
      await assert.rejects(f.admin.decide(person.id, identity.id, decision, person.actor), fails(403, 'independent_reviewer_required'));
    }
    await assert.rejects(f.admin.decide(f.reviewer.id, identity.id, { ...decision, expectedVersion: 2 }, f.reviewer.actor), fails(409, 'machine_identity_changed'));
    assert.equal((await f.admin.list(f.reviewer.id, {}, f.reviewer.actor)).identities[0]!.approvable, true);
    assert.equal((await f.admin.decide(f.reviewer.id, identity.id, decision, f.reviewer.actor)).identity.state, 'approved');
    assert.equal((await f.admin.decide(f.reviewer.id, identity.id, decision, f.reviewer.actor)).changed, false);
    await assert.rejects(f.admin.decide(f.reviewer.id, identity.id, { ...decision, decision: 'rejected' }, f.reviewer.actor), fails(409, 'machine_identity_closed'));

    await assert.rejects(f.admin.stop(f.reviewer.id, identity.id, { reference: 'ticket:2' }, f.reviewer.actor), fails(403, 'operator_access_denied'));
    assert.equal((await f.admin.stop(f.operator.id, identity.id, { reference: 'ticket:2' }, f.operator.actor)).identity.state, 'stopped');
    assert.equal((await f.store.stop(f.owner.id, f.owner.actor, identity.id, { confirm: true })).changed, false);
    const { history } = await f.store.detail(f.owner.id, f.owner.actor, identity.id);
    assert.deepEqual(history.map(item => [item.action, item.actorPersonId]), [['stopped_by_operator', null], ['approved', null], ['created', f.owner.id]]);
    const audit = await f.pool.query("SELECT action,reference FROM operator_audit_events WHERE target_type='machine_identity' ORDER BY id");
    assert.deepEqual(audit.rows, [{ action: 'machine_identity.approved', reference: 'ticket:1' }, { action: 'machine_identity.stopped', reference: 'ticket:2' }]);

    // The name is free again, and a rejected request is closed.
    const second = (await f.store.create(f.owner.id, f.owner.actor, f.request())).identity;
    await f.admin.decide(f.reviewer.id, second.id, { ...decision, decision: 'rejected' }, f.reviewer.actor);
    await assert.rejects(f.store.stop(f.owner.id, f.owner.actor, second.id, { confirm: true }), fails(409, 'machine_identity_closed'));
  } finally { await f.close(); }
});

test('an approved identity pauses at once when its owner, responsible person, app or end date no longer stands', async () => {
  const f = await fixture();
  try {
    const { identity } = await f.store.create(f.administrator.id, f.administrator.actor, f.request());
    // Not approvable while the responsible person is suspended.
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.administrator.id]);
    await assert.rejects(f.admin.decide(f.reviewer.id, identity.id, { decision: 'approved', reference: 'ticket:1', expectedVersion: 1 }, f.reviewer.actor), fails(409, 'machine_identity_not_approvable'));
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.administrator.id]);
    await f.admin.decide(f.reviewer.id, identity.id, { decision: 'approved', reference: 'ticket:1', expectedVersion: 1 }, f.reviewer.actor);
    assert.equal(await state(f, identity.id), 'approved');

    // The person who registered it leaves: it pauses until a current manager takes over, then works again.
    await f.organizations.leaveOrRemove(f.owner.id, f.organization.id, f.administrator.id);
    assert.equal(await state(f, identity.id), 'responsible_person_needed');
    await assert.rejects(f.store.takeResponsibility(f.administrator.id, f.administrator.actor, identity.id, { expectedVersion: 2 }), fails(404, 'machine_identity_not_found'));
    await assert.rejects(f.store.takeResponsibility(f.owner.id, f.owner.actor, identity.id, { expectedVersion: 1 }), fails(409, 'machine_identity_changed'));
    const taken = await f.store.takeResponsibility(f.owner.id, f.owner.actor, identity.id, { expectedVersion: 2 });
    assert.deepEqual([taken.changed, taken.identity.state, taken.identity.responsiblePersonId], [true, 'approved', f.owner.id]);
    assert.equal((await f.store.takeResponsibility(f.owner.id, f.owner.actor, identity.id, { expectedVersion: 2 })).changed, false);

    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.organization.id]);
    assert.equal(await state(f, identity.id), 'owner_unavailable');
    await f.pool.query("UPDATE organizations SET status='active' WHERE id=$1", [f.organization.id]);
    // The app moves to another owner.
    await f.pool.query('UPDATE applications SET owner_organization_id=NULL WHERE id=$1', [f.companyApp]);
    assert.equal(await state(f, identity.id), 'no_app_available');
    await f.pool.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [f.companyApp, f.organization.id]);
    assert.equal(await state(f, identity.id), 'approved');

    const ended = randomUUID();
    await f.pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,created_at,expires_at,status,decided_by,decided_at,decision_reference)
      VALUES($1,'service','Old sync','Copied orders until last week.',$2,$3,$3,now()-interval '30 days',now()-interval '1 day','approved',$4,now(),'ticket:9')`, [ended, f.organization.id, f.owner.id, f.reviewer.id]);
    assert.equal(await state(f, ended), 'expired');
  } finally { await f.close(); }
});

test('the database refuses edits, deletion, revival and overlong life', async () => {
  const f = await fixture();
  try {
    const { identity } = await f.store.create(f.owner.id, f.owner.actor, f.request());
    for (const sql of ["UPDATE machine_identities SET purpose='Something else entirely.' WHERE id=$1", "UPDATE machine_identities SET expires_at=expires_at+interval '1 day' WHERE id=$1",
      "UPDATE machine_identity_applications SET access='write' WHERE machine_identity_id=$1", "UPDATE machine_identity_events SET action='approved' WHERE machine_identity_id=$1",
      'DELETE FROM machine_identities WHERE id=$1', 'DELETE FROM machine_identity_events WHERE machine_identity_id=$1']) {
      await assert.rejects(f.pool.query(sql, [identity.id]), /cannot change|never deleted|append-only|permission denied/, sql);
    }
    await f.store.stop(f.owner.id, f.owner.actor, identity.id, { confirm: true });
    await assert.rejects(f.pool.query("UPDATE machine_identities SET status='requested',stopped_by=NULL,stopped_at=NULL WHERE id=$1", [identity.id]), /earlier state/);
    await assert.rejects(f.pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_person_id,created_by,responsible_person_id,expires_at)
      VALUES(gen_random_uuid(),'service','Forever','Never ends if allowed.',$1,$1,$1,now()+interval '3 years')`, [f.owner.id]), /end_date/);
  } finally { await f.close(); }
});

test('one owner cannot pass the limit, even with simultaneous requests', async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < machineIdentityMaxOpen - 1; index++) await f.store.create(f.owner.id, f.owner.actor, f.request({ name: `Agent ${index}` }));
    const results = await Promise.allSettled(['A last', 'B last', 'C last'].map(name => f.store.create(f.owner.id, f.owner.actor, f.request({ name }))));
    assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
    for (const item of results) if (item.status === 'rejected') assert(fails(409, 'machine_identity_limit_reached')(item.reason));
  } finally { await f.close(); }
});
