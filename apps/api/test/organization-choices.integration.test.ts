import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { AccountExportStore } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { OrganizationChoiceStore } from '../src/organization-choices.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const f = await openIsolatedDatabase();
  const web = { issuer: 'https://choices.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
  const person = await new PostgresIdentityStore(f.pool).resolve(web);
  const organizations = new OrganizationStore(f.pool), connections = new AccountConnectionsStore(f.pool);
  const app = { ...web, client: 'sample-app', sid: randomUUID() }, other = { ...web, client: 'other-app', sid: randomUUID() };
  for (const actor of [app, other]) await connections.record(person.id, actor);
  const first = await organizations.create(person.id, 'First organization', web), second = await organizations.create(person.id, 'Second organization', web);
  const choices = new OrganizationChoiceStore(f.pool, { forApplications: async () => new Map() });
  return { f, web, person, organizations, connections, app, other, first, second, choices };
}

test('an app sees only the organization the person chose, in every contract version, and other apps are unaffected', async () => {
  const { f, web, person, organizations, app, other, first, second, choices } = await fixture();
  const ids = async (actor: typeof app) => (await organizations.activeMemberships(person.id, actor)).map(row => row.id);
  try {
    assert.deepEqual(await ids(app), [first.id, second.id], 'before a choice the earlier contracts are unchanged');
    assert.deepEqual(await organizations.sharedOrganization(person.id, app), { choice: { state: 'not_chosen', path: '/apps/connected/sample-app/organization' }, organizations: [] });
    const before = await choices.get(person.id, web, 'sample-app');
    assert.deepEqual([before.choice.state, before.choice.version, before.organizations.map(row => row.id)], ['not_chosen', 0, [first.id, second.id]]);

    const saved = await choices.choose(person.id, web, 'sample-app', { expectedVersion: 0, organizationId: second.id });
    assert.deepEqual([saved.version, saved.changed], [1, true]);
    assert.equal((await choices.choose(person.id, web, 'sample-app', { expectedVersion: 0, organizationId: second.id })).changed, false, 'a retry records nothing');
    assert.deepEqual(await ids(app), [second.id]);
    assert.deepEqual((await organizations.activeMemberships(person.id, app, true)).map(row => row.id), [second.id]);
    const shared = await organizations.sharedOrganization(person.id, app);
    assert.deepEqual([shared.choice.state, shared.organizations.map(row => [row.id, row.role, row.organizationStatus])], ['chosen', [[second.id, 'owner', 'active']]]);
    assert.deepEqual(await ids(other), [first.id, second.id]);
    assert.deepEqual(await ids(web), [first.id, second.id], 'AccessLobby itself still shows everything');

    await assert.rejects(choices.choose(person.id, web, 'sample-app', { expectedVersion: 0, organizationId: null }), refusal(409, 'organization_choice_changed'));
    await choices.choose(person.id, web, 'sample-app', { expectedVersion: 1, organizationId: null });
    assert.deepEqual(await ids(app), []);
    assert.equal((await organizations.sharedOrganization(person.id, app)).choice.state, 'none');
    const exported = await new AccountExportStore(f.pool).export(person.id, web);
    assert.deepEqual(exported.organizationChoicesForApps.map(row => [row.clientId, row.organizationId]), [['sample-app', second.id], ['sample-app', null]]);
  } finally { await f.close(); }
});

test('a choice ends with the membership it was made in, and joining again does not revive it', async () => {
  const { f, web, person, organizations, app, first, choices } = await fixture();
  try {
    await choices.choose(person.id, web, 'sample-app', { expectedVersion: 0, organizationId: first.id });
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [first.id]);
    assert.deepEqual(await organizations.activeMemberships(person.id, app), []);
    assert.equal((await organizations.sharedOrganization(person.id, app)).organizations[0]!.organizationStatus, 'suspended');
    await assert.rejects(choices.choose(person.id, web, 'sample-app', { expectedVersion: 1, organizationId: first.id }), refusal(404, 'organization_not_found'));
    await f.pool.query("UPDATE organizations SET status='active' WHERE id=$1", [first.id]);

    await f.pool.query("UPDATE organization_memberships SET status='removed',ended_at=clock_timestamp() WHERE organization_id=$1 AND person_id=$2", [first.id, person.id]);
    assert.deepEqual(await organizations.sharedOrganization(person.id, app), { choice: { state: 'ended', path: '/apps/connected/sample-app/organization' }, organizations: [] });
    assert.deepEqual(await organizations.activeMemberships(person.id, app), [], 'an ended choice never falls back to every membership');
    await f.pool.query("UPDATE organization_memberships SET status='active',joined_at=clock_timestamp()+interval '1 millisecond',ended_at=NULL WHERE organization_id=$1 AND person_id=$2", [first.id, person.id]);
    assert.equal((await choices.get(person.id, web, 'sample-app')).choice.state, 'ended');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((await choices.choose(person.id, web, 'sample-app', { expectedVersion: 1, organizationId: first.id })).version, 2);
    assert.equal((await organizations.sharedOrganization(person.id, app)).choice.state, 'chosen');
  } finally { await f.close(); }
});

test('only the person, in AccessLobby, for a connected app and their own organization, can choose', async () => {
  const { f, web, person, connections, app, first, choices } = await fixture();
  try {
    const strangerActor = { ...web, subject: randomUUID(), sid: randomUUID() };
    const stranger = await new PostgresIdentityStore(f.pool).resolve(strangerActor);
    const foreign = await new OrganizationStore(f.pool).create(stranger.id, 'Not yours', strangerActor);
    const choose = (clientId: unknown, body: unknown, actor = web) => choices.choose(person.id, actor, clientId, body);
    await assert.rejects(choose('sample-app', { expectedVersion: 0, organizationId: first.id }, app), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(choose('sample-app', { expectedVersion: 0, organizationId: foreign.id }), refusal(404, 'organization_not_found'));
    for (const client of ['never-used', 'accesslobby-web', '../x', undefined]) await assert.rejects(choose(client, { expectedVersion: 0, organizationId: null }), refusal(404, 'app_connection_not_found'));
    for (const body of [null, {}, { expectedVersion: 0 }, { expectedVersion: '0', organizationId: null }, { expectedVersion: 0, organizationId: 'all' }, { expectedVersion: 0, organizationId: null, extra: 1 }]) {
      await assert.rejects(choose('sample-app', body), refusal(400, 'invalid_organization_choice'));
    }
    const both = await Promise.allSettled([first.id, null].map(organizationId => choose('sample-app', { expectedVersion: 0, organizationId })));
    assert.deepEqual(both.map(result => result.status).sort(), ['fulfilled', 'rejected'], 'two answers from one page: only one is kept');
    const [row] = (await connections.connections(person.id, web)).connections.filter(item => item.clientId === 'sample-app');
    await connections.disconnect(person.id, web, 'sample-app', { expectedVersion: row!.version });
    await assert.rejects(choices.get(person.id, web, 'sample-app'), refusal(404, 'app_connection_not_found'));
    await assert.rejects(f.pool.query('UPDATE person_application_organization_choices SET organization_id=NULL'), /append-only/);
    await assert.rejects(f.pool.query('DELETE FROM person_application_organization_choices'), /append-only|permission denied/);
  } finally { await f.close(); }
});
