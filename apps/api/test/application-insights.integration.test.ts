import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationInsightsStore } from '../src/application-insights.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { DirectoryVisibility } from '../src/directory-visibility.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { insightTotal } from '../src/insight-totals.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

test('a small total is hidden, while none and larger totals are shown', () => {
  assert.deepEqual([0, 1, 4, 5, 120].map(count => insightTotal(count).value), [0, null, null, 5, 120]);
});

test('app insights count connections for current managers only, and never name a person', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const issuer = 'https://insights.fixture.invalid/realms/owned';
    const signIn = async () => {
      const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, administrator, member, stranger] = [await signIn(), await signIn(), await signIn(), await signIn()];
    const organization = await new OrganizationStore(pool).create(owner.id, 'Insights test company');
    await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
      VALUES($1,$2,'administrator','active'),($1,$3,'member','active')`, [organization.id, administrator.id, member.id]);
    const app = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'insights-app', name: 'Insights app',
      redirectUri: 'https://insights.example.test/callback', logoutUri: 'https://insights.example.test/', visibility: 'discoverable',
      admission: 'authenticated_open', organizationId: organization.id });
    const store = new ApplicationInsightsStore(pool);
    await assert.rejects(store.detail(owner.id, app.id, owner.actor), fails(409, 'application_insights_unavailable'));
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),origin_verified_host='insights.example.test',review_reference='test:insights' WHERE id=$1", [app.id]);
    const empty = await store.detail(owner.id, app.id, owner.actor);
    assert.deepEqual(empty.totals, { connected: { value: 0 }, joined: { value: 0 }, joinedBefore: { value: 0 }, seen: { value: 0 }, returned: { value: 0 } });

    // days since first connection, days since last seen, disconnected, suspended
    const add = async (count: number, first: number, last: number, options: { gone?: boolean; suspended?: boolean; client?: string } = {}) => {
      for (let index = 0; index < count; index++) {
        const id = randomUUID();
        await pool.query('INSERT INTO persons(id,status) VALUES($1,$2)', [id, options.suspended ? 'suspended' : 'active']);
        await pool.query(`INSERT INTO person_application_connections(person_id,client_id,first_connected_at,last_signed_in_at,disconnected_at)
          VALUES($1,$2,now()-make_interval(days => $3),now()-make_interval(days => $4),CASE WHEN $5 THEN now() END)`,
        [id, options.client ?? 'insights-app', first, last, options.gone ?? false]);
      }
    };
    await add(6, 3, 1);
    await add(7, 40, 2);
    await add(5, 90, 60);
    await add(2, 45, 35, { gone: true });
    await add(9, 2, 1, { suspended: true });
    await add(8, 2, 1, { client: 'another-app' });
    const result = await store.detail(administrator.id, app.id, administrator.actor);
    assert.deepEqual(result.totals, { connected: { value: 18 }, joined: { value: 6 }, joinedBefore: { value: 9 },
      seen: { value: 13 }, returned: { value: 7 } });
    assert.deepEqual(Object.keys(result).sort(), ['application', 'contract', 'countedAt', 'directory', 'minimum', 'periodDays', 'totals']);

    // INS-003: its directory views come with the same answer, and only its own.
    const none = { browsed: { value: 0 }, found: { value: 0 }, opened: { value: 0 } };
    assert.deepEqual(result.directory, { listed: false, periodDays: 28, minimum: 5, since: null, current: none, previous: null });
    const views = new DirectoryVisibility(pool);
    for (let index = 0; index < 6; index++) views.count('app', 'found', [app.id, randomUUID()]);
    views.count('app', 'opened', [app.id]);
    await views.flush();
    const { current } = (await store.detail(owner.id, app.id, owner.actor)).directory;
    assert.deepEqual(current, { browsed: { value: 0 }, found: { value: 6 }, opened: { value: null } });

    for (const person of [member, stranger]) {
      await assert.rejects(store.detail(person.id, app.id, person.actor), fails(404, 'application_not_found'));
    }
    await assert.rejects(store.detail(owner.id, app.id, { ...owner.actor, client: 'insights-app' }), fails(403, 'first_party_only'));
    await assert.rejects(store.detail(stranger.id, app.id, owner.actor), (error: unknown) => error instanceof ApplicationError);

    // A manager who is demoted loses the totals at once.
    await new OrganizationStore(pool).changeRole(owner.id, organization.id, administrator.id, 'member');
    await assert.rejects(store.detail(administrator.id, app.id, administrator.actor), fails(404, 'application_not_found'));
  } finally { await close(); }
});
