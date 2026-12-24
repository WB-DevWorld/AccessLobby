import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { AccountExportStore } from '../src/account-export.js';
import { readAgentChange, requestAgentChange } from '../src/agent-changes.js';
import { ApplicationError } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { MachineAppRequestStore, parseMachineAppAnswer } from '../src/machine-app-permissions.js';
import { MachineIdentityStore } from '../src/machine-identities.js';
import { isMachinePass, issueMachinePass, machinePassEntry } from '../src/machine-passes.js';
import { machineEntry } from '../src/machine-sign-in.js';
import { OperatorError } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { PersonAgentStore } from '../src/person-agents.js';
import { SharingRecordStore } from '../src/sharing-record.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) =>
  (error instanceof OperatorError || error instanceof ApplicationError) && error.status === status && error.code === code;
const denied = fails(403, 'machine_access_denied');

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async () => {
    const actor = { issuer: 'https://agents.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
  };
  const [owner, shop, person, reviewer] = [await signIn(), await signIn(), await signIn(), await signIn()];
  const company = await new OrganizationStore(pool).create(owner.id, 'Report company');
  const shopCompany = await new OrganizationStore(pool).create(shop.id, 'Shop company');
  const app = async (clientId: string, manager: string, organizationId: string | null, admission = 'authenticated_open') => {
    const id = randomUUID();
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
        activated_at,origin_verified_at,origin_verified_host,review_reference)
      VALUES($1,$2,$3,$4,$5,$6,$7,'hidden',$8,$9,'active','first_party',now(),now(),$10,'test:agents')`,
    [id, clientId, `App ${clientId}`, manager, organizationId, `https://${clientId}.example.test/callback`, `https://${clientId}.example.test/`, admission, randomBytes(32).toString('hex'), `${clientId}.example.test`]);
    return id;
  };
  const ownApp = await app('own-app', owner.id, company.id), shopApp = await app('shop-app', shop.id, shopCompany.id), otherApp = await app('other-app', shop.id, null);
  const identities = new MachineIdentityStore(pool), apps = new MachineAppRequestStore(pool), agents = new PersonAgentStore(pool);
  const register = async (name: string, applications: { id: string; access: 'read' | 'write' }[], organizationId: string | null = company.id, kind = 'ai_agent', working = true) => {
    const id = (await identities.create(owner.id, owner.actor, { kind, name, purpose: 'Prepares the weekly report.', organizationId, days: 90, applications })).identity.id;
    if (working) {
      await pool.query(`UPDATE machine_identities SET status='approved',decided_by=$2,decided_at=now(),decision_reference='ticket:1',version=version+1 WHERE id=$1`, [id, reviewer.id]);
      await pool.query(`INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by,status,ready_at) VALUES($1,'{}',$2,$3,'ready',now()-interval '1 minute')`,
        [id, randomBytes(32).toString('base64url'), owner.id]);
    }
    return id;
  };
  const machine = (id: string) => ({ identityId: id, issuedAt: now() });
  const connect = (who: { id: string }, clientId: string) => new AccountConnectionsStore(pool).record(who.id, { issuer: 'x', subject: 'x', client: clientId, issuedAt: now() } as never);
  return { pool, close, owner, shop, person, company, shopCompany, ownApp, shopApp, otherApp, app, identities, apps, agents, register, machine, connect };
}

test('an answer about someone else\'s service is complete and bounded', () => {
  assert.deepEqual(parseMachineAppAnswer({ answer: 'approved', access: 'read', days: 90 }), { answer: 'approved', access: 'read', days: 90 });
  for (const bad of [null, {}, { answer: 'approved' }, { answer: 'approved', access: 'admin', days: 9 }, { answer: 'approved', access: 'read', days: 0 },
    { answer: 'approved', access: 'read', days: 366 }, { answer: 'refused', days: 3 }, { answer: 'maybe' }]) {
    assert.throws(() => parseMachineAppAnswer(bad), fails(400, 'invalid_machine_app_answer'), JSON.stringify(bad));
  }
});

test('an app of another owner opens only with that owner\'s yes, only by a pass, and only while the yes stands', async () => {
  const f = await fixture();
  try {
    // An organization may register an agent that has no app yet; a person may not.
    const id = await f.register('Report agent', []);
    await assert.rejects(f.identities.create(f.owner.id, f.owner.actor, { kind: 'service', name: 'Mine', purpose: 'Has no app at all.', organizationId: null, days: 9, applications: [] }), fails(400, 'invalid_machine_identity'));
    const ask = (clientId: string, access = 'write', who = f.owner, agent = id) => f.apps.request(who.id, who.actor, agent, { clientId, access });
    await assert.rejects(ask('shop-app', 'write', f.shop), fails(404, 'machine_identity_not_found'));
    await assert.rejects(ask('missing-app'), fails(404, 'machine_app_not_found'));
    await assert.rejects(ask('own-app'), fails(409, 'machine_app_same_owner'));
    await assert.rejects(ask('shop-app', 'admin'), fails(400, 'invalid_machine_app_request'));
    const waiting = await f.register('Not yet approved', [], f.company.id, 'service', false);
    await assert.rejects(ask('shop-app', 'read', f.owner, waiting), fails(409, 'machine_identity_not_approved'));
    const personal = await f.app('personal-app', f.owner.id, null);
    const mine = await f.register('My own agent', [{ id: personal, access: 'read' }], null);
    await assert.rejects(ask('shop-app', 'read', f.owner, mine), fails(409, 'machine_app_organization_required'));

    const asked = await ask('shop-app');
    assert.deepEqual(asked.identity.otherApplications.map(item => [item.clientId, item.access, item.state]), [['shop-app', 'write', 'requested']]);
    assert.equal(asked.identity.state, 'no_app_available');
    assert.equal((await ask('shop-app')).changed, false, 'Asking twice makes one request');
    await assert.rejects(issueMachinePass(f.pool, f.machine(id), { clientId: 'shop-app' }), denied);

    const list = await f.apps.forApplication(f.shop.id, f.shop.actor, f.shopApp);
    assert.deepEqual(list.services.map(item => [item.name, item.organization.name, item.state, item.serviceWorking]), [['Report agent', 'Report company', 'requested', true]]);
    assert(!JSON.stringify(list).includes(f.owner.id), 'The person who asked is not shown to the app\'s owner');
    const permission = list.services[0]!.id;
    const answer = (input: unknown, who = f.shop, app = f.shopApp) => f.apps.answer(who.id, who.actor, app, permission, input);
    // Nobody but the app's own managers can say yes, and not through another app.
    await assert.rejects(answer({ answer: 'approved', access: 'read', days: 30 }, f.owner), fails(404, 'application_not_found'));
    await assert.rejects(answer({ answer: 'approved', access: 'read', days: 30 }, f.shop, f.otherApp), fails(404, 'machine_app_request_not_found'));
    await assert.rejects(answer({ answer: 'ended' }), fails(409, 'machine_app_request_closed'));
    assert.equal((await answer({ answer: 'approved', access: 'read', days: 30 })).services[0]!.state, 'allowed');
    assert.equal((await answer({ answer: 'approved', access: 'read', days: 30 })).changed, false);

    // The token itself never opens it: an app that saw the token could show it elsewhere.
    await assert.rejects(machineEntry(f.pool, f.machine(id), 'shop-app'), denied);
    const { pass, application } = await issueMachinePass(f.pool, f.machine(id), { clientId: 'shop-app' });
    assert(isMachinePass(pass)); assert.equal(application.access, 'read', 'The owner allowed less than was asked');
    const entry = await machinePassEntry(f.pool, pass, 'shop-app');
    assert.deepEqual([entry.identity.id, entry.identity.organizationId, entry.application, 'person' in entry], [id, f.company.id, { clientId: 'shop-app', access: 'read' }, false]);
    for (const clientId of ['other-app', 'own-app']) await assert.rejects(machinePassEntry(f.pool, pass, clientId), denied);
    await assert.rejects(machinePassEntry(f.pool, `almp_${'A'.repeat(43)}`, 'shop-app'), denied);
    assert.equal((await f.pool.query('SELECT 1 FROM machine_passes WHERE pass_hash=$1 OR pass_hash LIKE $2', [pass, '%almp%'])).rowCount, 0, 'Only a hash is stored');

    // A replaced key ends passes made before it.
    await f.pool.query("UPDATE machine_identity_sign_in SET ready_at=now()+interval '5 seconds' WHERE machine_identity_id=$1", [id]);
    await assert.rejects(machinePassEntry(f.pool, pass, 'shop-app'), denied);
    await f.pool.query("UPDATE machine_identity_sign_in SET ready_at=now()-interval '1 minute' WHERE machine_identity_id=$1", [id]);
    await machinePassEntry(f.pool, pass, 'shop-app');

    // The yes belongs to the owner who gave it.
    await f.pool.query('UPDATE applications SET owner_organization_id=NULL WHERE id=$1', [f.shopApp]);
    await assert.rejects(machinePassEntry(f.pool, pass, 'shop-app'), denied);
    assert.equal((await f.identities.detail(f.owner.id, f.owner.actor, id)).identity.otherApplications[0]!.state, 'paused');
    await f.pool.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [f.shopApp, f.shopCompany.id]);
    await machinePassEntry(f.pool, pass, 'shop-app');
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.shopCompany.id]);
    await assert.rejects(machinePassEntry(f.pool, pass, 'shop-app'), denied);
    await f.pool.query("UPDATE organizations SET status='active' WHERE id=$1", [f.shopCompany.id]);

    assert.equal((await answer({ answer: 'ended' })).services[0]!.state, 'ended');
    await assert.rejects(machinePassEntry(f.pool, pass, 'shop-app'), denied);
    await assert.rejects(answer({ answer: 'approved', access: 'read', days: 30 }), fails(409, 'machine_app_request_closed'));

    // Asked again and refused: no second question for a while. A question can be taken back.
    await ask('shop-app', 'read');
    const again = (await f.apps.forApplication(f.shop.id, f.shop.actor, f.shopApp)).services[0]!;
    await assert.rejects(f.apps.answer(f.shop.id, f.shop.actor, f.shopApp, again.id, { answer: 'approved', access: 'write', days: 30 }), fails(400, 'invalid_machine_app_answer'));
    await f.apps.answer(f.shop.id, f.shop.actor, f.shopApp, again.id, { answer: 'refused' });
    await assert.rejects(ask('shop-app'), fails(409, 'machine_app_refused_recently'));
    const other = (await ask('other-app')).identity.otherApplications.find(item => item.clientId === 'other-app')!;
    await assert.rejects(f.apps.withdraw(f.shop.id, f.shop.actor, id, other.id, { confirm: true }), fails(404, 'machine_identity_not_found'));
    assert.equal((await f.apps.withdraw(f.owner.id, f.owner.actor, id, other.id, { confirm: true })).identity.otherApplications.find(item => item.id === other.id)!.state, 'ended');

    for (const sql of ['DELETE FROM machine_app_permissions', "UPDATE machine_app_permissions SET status='approved'", 'TRUNCATE machine_app_permissions CASCADE',
      "UPDATE machine_app_permissions SET requested_access='write'"]) await assert.rejects(f.pool.query(sql), undefined, sql);
  } finally { await f.close(); }
});

test('an ended yes makes room for a new question, and old passes are cleared away', async () => {
  const f = await fixture();
  try {
    const id = await f.register('Report agent', [{ id: f.ownApp, access: 'write' }]);
    await f.pool.query(`INSERT INTO machine_app_permissions(id,machine_identity_id,application_id,requested_access,requested_by,requested_at,status,access,decided_by,decided_at,expires_at,app_owner_organization_id)
      VALUES($1,$2,$3,'read',$4,now()-interval '9 days','approved','read',$5,now()-interval '8 days',now()-interval '1 day',$6)`, [randomUUID(), id, f.shopApp, f.owner.id, f.shop.id, f.shopCompany.id]);
    assert.equal((await f.identities.detail(f.owner.id, f.owner.actor, id)).identity.otherApplications[0]!.state, 'expired');
    await assert.rejects(issueMachinePass(f.pool, f.machine(id), { clientId: 'shop-app' }), denied);
    assert.equal((await f.apps.request(f.owner.id, f.owner.actor, id, { clientId: 'shop-app', access: 'read' })).identity.otherApplications[0]!.state, 'requested');
    // A pass also works for an app of the same owner, where the token does too.
    await machineEntry(f.pool, f.machine(id), 'own-app');
    const first = (await issueMachinePass(f.pool, f.machine(id), { clientId: 'own-app' })).pass;
    await f.pool.query("UPDATE machine_passes SET created_at=now()-interval '9 minutes',expires_at=now()-interval '5 minutes'");
    await assert.rejects(machinePassEntry(f.pool, first, 'own-app'), denied);
    await issueMachinePass(f.pool, f.machine(id), { clientId: 'own-app' });
    assert.equal((await f.pool.query('SELECT 1 FROM machine_passes')).rowCount, 1);
    for (const bad of [null, {}, { clientId: 'Own App' }, { clientId: 'own-app', extra: 1 }, { clientId: 'own-app', permissionId: 'x' }]) {
      await assert.rejects(issueMachinePass(f.pool, f.machine(id), bad), fails(400, 'invalid_machine_pass'));
    }
  } finally { await f.close(); }
});

test('an AI agent acts for a person only in the app, at the level and for the time that person allowed', async () => {
  const f = await fixture();
  try {
    const id = await f.register('Report agent', [{ id: f.ownApp, access: 'write' }]), service = await f.register('Nightly service', [{ id: f.ownApp, access: 'write' }], f.company.id, 'service');
    const allow = (input: unknown, agent = id, who = f.person) => f.agents.allow(who.id, who.actor, agent, input);
    const good = { clientId: 'own-app', access: 'read', days: 7 };
    await assert.rejects(allow(good, service), fails(404, 'agent_not_found'));
    await assert.rejects(allow(good), fails(409, 'agent_app_unavailable'), 'The person does not use the app yet');
    await f.connect(f.person, 'own-app');
    for (const bad of [{ ...good, days: 91 }, { ...good, days: 0 }, { ...good, access: 'admin' }, { clientId: 'own-app' }]) await assert.rejects(allow(bad), fails(400, 'invalid_agent_permission'));

    const { permissionId, permissions, agent } = await allow(good);
    assert.deepEqual([permissions[0]!.state, permissions[0]!.access, agent.organizationName, agent.mine], ['allowed', 'read', 'Report company', false]);
    const issue = (permission: string, clientId = 'own-app', by = id) => issueMachinePass(f.pool, f.machine(by), { clientId, permissionId: permission });
    const made = await issue(permissionId);
    assert(!JSON.stringify(made).includes(f.person.id), 'The agent is not told whom the AccessLobby ID belongs to');
    const entry = await machinePassEntry(f.pool, made.pass, 'own-app');
    assert.deepEqual([entry.application.access, (entry as { person?: { id: string } }).person?.id], ['read', f.person.id], 'The lower of the two levels counts');
    // Another agent, or another app, cannot use the number.
    const second = await f.register('Second agent', [{ id: f.ownApp, access: 'write' }]);
    await assert.rejects(issue(permissionId, 'own-app', second), denied);
    await assert.rejects(issue(permissionId, 'shop-app'), denied);
    await assert.rejects(issue(randomUUID()), denied);
    // Without the person's number the agent acts as itself, and the answer names nobody.
    assert.equal('person' in await machinePassEntry(f.pool, (await issueMachinePass(f.pool, f.machine(id), { clientId: 'own-app' })).pass, 'own-app'), false);

    // A new answer replaces the earlier one at once.
    const wider = await allow({ ...good, access: 'write' });
    await assert.rejects(machinePassEntry(f.pool, made.pass, 'own-app'), denied);
    assert.equal((await machinePassEntry(f.pool, (await issue(wider.permissionId)).pass, 'own-app')).application.access, 'write');
    // Two answers at the same moment leave one that counts.
    await Promise.all([allow(good), allow(good)]);
    assert.equal((await f.pool.query('SELECT 1 FROM person_agent_permissions WHERE ended_at IS NULL')).rowCount, 1);

    // Only the person can stop it, and stopping counts at once.
    const current = (await f.agents.overview(f.person.id, f.person.actor)).permissions[0]!, pass = (await issue(current.id)).pass;
    await assert.rejects(f.agents.stop(f.owner.id, f.owner.actor, current.id, { confirm: true }), fails(404, 'agent_permission_not_found'));
    assert.equal((await f.agents.stop(f.person.id, f.person.actor, current.id, { confirm: true })).changed, true);
    assert.equal((await f.agents.stop(f.person.id, f.person.actor, current.id, { confirm: true })).changed, false);
    await assert.rejects(machinePassEntry(f.pool, pass, 'own-app'), denied);

    // Disconnecting the app ends it, and signing in to the app again does not bring it back.
    const last = await allow(good), lastPass = (await issue(last.permissionId)).pass;
    const connections = new AccountConnectionsStore(f.pool), version = (await connections.connections(f.person.id, f.person.actor)).connections[0]!.version;
    await connections.disconnect(f.person.id, f.person.actor, 'own-app', { expectedVersion: version });
    await f.pool.query("UPDATE person_application_connections SET disconnected_at=NULL WHERE person_id=$1", [f.person.id]);
    await assert.rejects(machinePassEntry(f.pool, lastPass, 'own-app'), denied);
    assert.equal((await f.agents.overview(f.person.id, f.person.actor)).permissions[0]!.endReason, 'disconnected');

    const mine = (await new AccountExportStore(f.pool).export(f.person.id, f.person.actor)).agentPermissions;
    assert.equal(mine.length, 5); assert.equal(mine.at(-1)!.endReason, 'disconnected');
    const record = await new SharingRecordStore(f.pool).record(f.person.id, f.person.actor);
    assert.equal(record.apps[0]!.agentPermissions.length, 5);
    for (const sql of ['DELETE FROM person_agent_permissions', 'UPDATE person_agent_permissions SET ended_at=NULL,end_reason=NULL', 'TRUNCATE person_agent_permissions CASCADE']) {
      await assert.rejects(f.pool.query(sql), undefined, sql);
    }
  } finally { await f.close(); }
});

test('a person\'s permission gives no more than the agent and the person may do themselves', async () => {
  const f = await fixture();
  try {
    const members = await f.app('members-app', f.owner.id, f.company.id, 'grant_required');
    const id = await f.register('Report agent', [{ id: f.ownApp, access: 'read' }, { id: members, access: 'write' }]);
    await f.connect(f.person, 'own-app'); await f.connect(f.person, 'members-app');
    await assert.rejects(f.agents.allow(f.person.id, f.person.actor, id, { clientId: 'own-app', access: 'write', days: 7 }), fails(409, 'agent_access_too_high'));
    const { permissionId } = await f.agents.allow(f.person.id, f.person.actor, id, { clientId: 'members-app', access: 'write', days: 7 });
    const issue = () => issueMachinePass(f.pool, f.machine(id), { clientId: 'members-app', permissionId });
    await assert.rejects(issue(), denied, 'The person has no entry to the app');
    assert.equal((await f.agents.overview(f.person.id, f.person.actor)).permissions[0]!.state, 'paused');
    await f.pool.query(`INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)`, [members, f.person.id, f.owner.id]);
    const { pass } = await issue();
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.person.id]);
    await assert.rejects(machinePassEntry(f.pool, pass, 'members-app'), denied);
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.person.id]);
    await machinePassEntry(f.pool, pass, 'members-app');
    await f.identities.stop(f.owner.id, f.owner.actor, id, { confirm: true });
    await assert.rejects(machinePassEntry(f.pool, pass, 'members-app'), denied);
    // A stopped agent still opens for the person who has something to stop there.
    assert.deepEqual((await f.agents.agent(f.person.id, f.person.actor, id)).applications, []);
    await assert.rejects(f.agents.agent(f.shop.id, f.shop.actor, id), fails(404, 'agent_not_found'));
  } finally { await f.close(); }
});

test('an agent that must ask changes one thing for one yes, and nothing without it', async () => {
  const f = await fixture();
  try {
    const id = await f.register('Report agent', [{ id: f.ownApp, access: 'write' }]), reader = await f.register('Reading agent', [{ id: f.ownApp, access: 'read' }]);
    await f.connect(f.person, 'own-app');
    await assert.rejects(f.agents.allow(f.person.id, f.person.actor, reader, { clientId: 'own-app', access: 'ask', days: 7 }), fails(409, 'agent_access_too_high'));
    const { permissionId, permissions } = await f.agents.allow(f.person.id, f.person.actor, id, { clientId: 'own-app', access: 'ask', days: 7 });
    assert.equal(permissions[0]!.access, 'ask');
    const summary = 'Change the delivery date of order 1042 to 3 January.';
    const ask = (words: unknown = summary, permission = permissionId, by = id) => requestAgentChange(f.pool, f.machine(by), { clientId: 'own-app', permissionId: permission, summary: words });
    const pass = (extra = {}) => issueMachinePass(f.pool, f.machine(id), { clientId: 'own-app', permissionId, ...extra });
    const answer = (changeId: string, value: unknown, who = f.person) => f.agents.answerChange(who.id, who.actor, changeId, { answer: value });

    // Without a yes it reads, and is told that it has to ask.
    const plain = await pass();
    assert.deepEqual([plain.application.access, plain.application.asksBeforeChange], ['read', true]);
    assert.equal('change' in await machinePassEntry(f.pool, plain.pass, 'own-app'), false);

    for (const bad of [null, 'short', 'x'.repeat(301), `Pay 10 \u202e01 cedis to the shop`, 'Two lines\nof text here', 7]) await assert.rejects(ask(bad), fails(400, 'invalid_agent_change'), JSON.stringify(bad));
    await assert.rejects(ask(summary, permissionId, reader), denied, 'Another agent cannot ask with this number');
    const { change } = await ask();
    assert.deepEqual([change.state, change.summary], ['waiting', summary]);
    assert.equal((await ask()).change.id, change.id, 'Repeating the question does not ask twice');
    await assert.rejects(pass({ changeId: change.id }), denied, 'Not answered yet');
    await assert.rejects(readAgentChange(f.pool, f.machine(reader), change.id), denied);
    assert.deepEqual((await f.agents.overview(f.person.id, f.person.actor)).changes.map(item => [item.id, item.agent.name, item.summary]), [[change.id, 'Report agent', summary]]);

    // Only the person answers, once.
    await assert.rejects(answer(change.id, 'allowed', f.owner), fails(404, 'agent_change_not_found'));
    await assert.rejects(answer(change.id, 'maybe'), fails(400, 'invalid_agent_change_answer'));
    assert.equal((await answer(change.id, 'allowed')).changed, true);
    assert.equal((await answer(change.id, 'allowed')).changed, false);
    await assert.rejects(answer(change.id, 'refused'), fails(409, 'agent_change_answered'));
    assert.equal((await readAgentChange(f.pool, f.machine(id), change.id)).change.state, 'allowed');
    assert.equal((await f.agents.overview(f.person.id, f.person.actor)).changes.length, 0);

    // One yes gives one pass, also when asked for twice at the same moment. The app gets the words the person saw.
    const tries = await Promise.allSettled([pass({ changeId: change.id }), pass({ changeId: change.id })]);
    const made = tries.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
    assert.equal(made.length, 1);
    const entry = await machinePassEntry(f.pool, made[0]!.pass, 'own-app') as { application: { access: string }; change?: unknown; person?: { id: string } };
    assert.deepEqual([entry.application.access, entry.change, entry.person?.id], ['write', { id: change.id, summary }, f.person.id]);
    assert.equal((await readAgentChange(f.pool, f.machine(id), change.id)).change.state, 'used');
    assert.equal((await pass()).application.access, 'read', 'The next pass reads only');

    // A no, a question left open too long and a yes left unused give nothing.
    const refused = (await ask('Cancel order 1042 completely.')).change.id; await answer(refused, 'refused');
    await assert.rejects(pass({ changeId: refused }), denied);
    const late = randomUUID(), unused = randomUUID();
    await f.pool.query("INSERT INTO agent_change_requests(id,permission_id,summary,requested_at,answer_by) VALUES($1,$2,'Left open too long.',now()-interval '25 hours',now()-interval '1 hour')", [late, permissionId]);
    await assert.rejects(answer(late, 'allowed'), fails(409, 'agent_change_expired'));
    await f.pool.query(`INSERT INTO agent_change_requests(id,permission_id,summary,requested_at,answer_by,answer,answered_at,use_by)
      VALUES($1,$2,'Allowed but not used.',now()-interval '3 hours',now()+interval '1 hour','allowed',now()-interval '2 hours',now()-interval '1 hour')`, [unused, permissionId]);
    await assert.rejects(pass({ changeId: unused }), denied);
    await assert.rejects(issueMachinePass(f.pool, f.machine(id), { clientId: 'own-app', changeId: change.id }), fails(400, 'invalid_machine_pass'));

    // It cannot bury the person in questions.
    for (let index = 0; index < 5; index += 1) await ask(`Change number ${index} of the plan.`);
    await assert.rejects(ask('One question too many.'), fails(429, 'agent_change_limit'));

    // Stopping the permission ends open questions and passes at once.
    const waiting = (await f.agents.overview(f.person.id, f.person.actor)).changes[0]!.id;
    await f.agents.stop(f.person.id, f.person.actor, permissionId, { confirm: true });
    await assert.rejects(machinePassEntry(f.pool, made[0]!.pass, 'own-app'), denied);
    assert.equal((await f.agents.overview(f.person.id, f.person.actor)).changes.length, 0);
    await assert.rejects(answer(waiting, 'allowed'), fails(409, 'agent_change_unavailable'));
    assert.equal((await answer(waiting, 'refused')).changed, true, 'A no is always taken');

    // An agent that may change by itself has nothing to ask.
    const free = await f.agents.allow(f.person.id, f.person.actor, id, { clientId: 'own-app', access: 'write', days: 7 });
    await assert.rejects(ask(summary, free.permissionId), fails(409, 'agent_change_not_needed'));
    await assert.rejects(issueMachinePass(f.pool, f.machine(id), { clientId: 'own-app', permissionId: free.permissionId, changeId: change.id }), denied, 'A yes belongs to its own permission');

    const mine = await new AccountExportStore(f.pool).export(f.person.id, f.person.actor);
    assert.deepEqual([mine.agentPermissions[0]!.access, mine.agentChangeRequests.find(item => item.changeId === change.id)?.askedFor], ['ask', summary]);
    assert.equal((await new SharingRecordStore(f.pool).record(f.person.id, f.person.actor)).apps[0]!.agentPermissions.at(-1)!.access, 'ask');
    for (const sql of ['DELETE FROM agent_change_requests', 'TRUNCATE agent_change_requests CASCADE', "UPDATE agent_change_requests SET summary='Something else entirely.'",
      "UPDATE agent_change_requests SET answer='allowed' WHERE answer='refused'", 'UPDATE agent_change_requests SET used_at=NULL', 'UPDATE person_agent_permissions SET asks_before_change=false WHERE ended_at IS NULL OR asks_before_change']) {
      await assert.rejects(f.pool.query(sql), undefined, sql);
    }
  } finally { await f.close(); }
});
