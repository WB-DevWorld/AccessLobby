import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationGroupStore } from '../src/application-groups.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { openIsolatedDatabase } from './isolated-database.js';

const fails = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;

test('managers group their own apps, and a change of owner takes an app out', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const now = Math.floor(Date.now() / 1000);
    const signIn = async () => {
      const actor = { issuer: 'https://groups.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, admin, stranger] = [await signIn(), await signIn(), await signIn()], organization = randomUUID();
    await pool.query("INSERT INTO organizations(id,name,created_by) VALUES($1,'Shop Ltd',$2)", [organization, admin.id]);
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active')", [organization, admin.id]);
    const register = async (clientId: string) => (await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId, name: clientId,
      redirectUri: `https://${clientId}.shop.com/callback`, logoutUri: `https://${clientId}.shop.com/`, visibility: 'hidden', admission: 'authenticated_open' })).id;
    const [web, phone, trial] = [await register('web'), await register('phone'), await register('trial')];
    const store = new ApplicationGroupStore(pool);
    const shape = async (by = owner) => { const view = await store.list(by.id, by.actor);
      return [Object.fromEntries(view.groups.map(group => [group.name, group.applications.map(app => `${app.clientId}:${app.environment}`)])), view.ungrouped.map(app => app.clientId)]; };
    assert.deepEqual(await shape(), [{}, ['phone', 'trial', 'web']]);

    await store.create(owner.id, owner.actor, { name: ' Shop ', applicationId: web, environment: 'live' });
    const { id: group } = (await store.list(owner.id, owner.actor)).groups[0]!;
    await store.place(owner.id, trial, owner.actor, { groupId: group, environment: 'test' });
    await store.place(owner.id, phone, owner.actor, { groupId: group, environment: 'test' });
    await store.place(owner.id, phone, owner.actor, { groupId: group, environment: 'live' });
    assert.deepEqual(await shape(), [{ Shop: ['phone:live', 'web:live', 'trial:test'] }, []]);

    await assert.rejects(store.place(stranger.id, web, stranger.actor, { groupId: null, environment: null }), fails(404, 'application_not_found'));
    await assert.rejects(store.rename(stranger.id, group, stranger.actor, { name: 'Mine now' }), fails(404, 'application_group_not_found'));
    await assert.rejects(store.place(owner.id, web, owner.actor, { groupId: randomUUID(), environment: 'live' }), fails(404, 'application_group_not_found'));
    for (const bad of [{ groupId: group, environment: 'staging' }, { groupId: null, environment: 'live' }, { groupId: group }]) {
      await assert.rejects(store.place(owner.id, web, owner.actor, bad), fails(400, 'invalid_application_group'));
    }
    await store.rename(owner.id, group, owner.actor, { name: 'Shop apps' });

    // The company takes one app over: it leaves the personal group without any extra step.
    await pool.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [phone, organization]);
    assert.deepEqual(await shape(), [{ 'Shop apps': ['web:live', 'trial:test'] }, []]);
    assert.deepEqual(await shape(admin), [{}, ['phone']], 'the new managers do not see the old group');
    await store.create(admin.id, admin.actor, { name: 'Company', applicationId: phone, environment: 'live' });
    assert.deepEqual(await shape(admin), [{ Company: ['phone:live'] }, []]);
    const company = (await store.list(admin.id, admin.actor)).groups[0]!.id;
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [organization, owner.id]);
    await assert.rejects(store.place(owner.id, web, owner.actor, { groupId: company, environment: 'live' }), fails(409, 'application_group_owner_mismatch'));

    // The last app leaving removes the group.
    for (const app of [web, trial]) await store.place(owner.id, app, owner.actor, { groupId: null, environment: null });
    assert.equal((await pool.query('SELECT 1 FROM application_groups WHERE id=$1', [group])).rowCount, 0);
    const events = await pool.query("SELECT count(*)::int AS count FROM application_events WHERE action='application.group_changed'");
    assert.equal(events.rows[0].count, 7);
  } finally { await close(); }
});
