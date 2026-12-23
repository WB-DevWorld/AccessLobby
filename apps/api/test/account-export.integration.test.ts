import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { AccountExportStore, accountExportContract } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://export.fixture.invalid/realms/owned';
  const identities = new PostgresIdentityStore(f.pool);
  const web = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
  const person = await identities.resolve(web);
  const otherWeb = { ...web, subject: randomUUID(), sid: randomUUID() };
  const other = await identities.resolve(otherWeb);
  return { f, issuer, web, person, other, otherWeb, store: new AccountExportStore(f.pool),
    connections: new AccountConnectionsStore(f.pool), peers: new PeerSessions(f.pool, issuer, async () => true) };
}

test('the export holds the person\'s own record and nothing that identifies a session or another person', async () => {
  const { f, web, person, other, otherWeb, store, connections, peers } = await fixture();
  try {
    const orgId = randomUUID();
    await f.pool.query("INSERT INTO organizations(id,name,created_by) VALUES($1,'Harbour Clinic',$2)", [orgId, other.id]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'member','active')", [orgId, other.id, person.id]);
    const unitId = randomUUID();
    await f.pool.query("INSERT INTO organization_units(id,organization_id,kind,name,created_by) VALUES($1,$2,'team','Night nurses',$3)", [unitId, orgId, other.id]);
    await f.pool.query('INSERT INTO organization_unit_members(id,unit_id,organization_id,person_id,added_by,is_lead) VALUES($1,$2,$3,$4,$5,true)',
      [randomUUID(), unitId, orgId, person.id, other.id]);
    const app = { ...web, client: 'matlao-web', sid: randomUUID() };
    await connections.record(person.id, app);
    await peers.issue(app, person.id);
    await connections.record(other.id, { ...otherWeb, client: 'enben-notes' });

    const result = await store.export(person.id, web);
    assert.equal(result.contract, accountExportContract);
    assert.equal(result.truncated, false);
    assert.equal(result.person.id, person.id);
    assert.equal(result.person.status, 'active');
    assert.deepEqual(result.signInLinks.map(link => link.subject), [web.subject]);
    assert.deepEqual(result.organizations.map(org => [org.name, org.role, org.status]), [['Harbour Clinic', 'member', 'active']]);
    assert.deepEqual(result.organizationUnits.map(unit => [unit.organizationName, unit.kind, unit.name, unit.lead, unit.endedAt]),
      [['Harbour Clinic', 'team', 'Night nurses', true, null]]);
    assert.deepEqual(result.connectedApps.map(item => item.clientId), ['matlao-web']);
    assert.deepEqual(result.favouriteApps, [], 'Favourites are part of the export (application-favourites test)');
    assert.equal(result.currentAppSessions.length, 1);
    assert.equal(result.currentAppSessions[0]!.clientId, 'matlao-web');

    const text = JSON.stringify(result);
    for (const secret of [web.sid, app.sid, other.id, otherWeb.subject]) assert(!text.includes(secret), 'No session ID or other person appears');
    assert(!/receipt_hash|"sid"/.test(text));
  } finally { await f.close(); }
});

test('only the person\'s own current first-party browser session can export', async () => {
  const { f, web, person, store } = await fixture();
  try {
    await assert.rejects(store.export(person.id, { ...web, client: 'matlao-web' }), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(store.export(person.id, { ...web, expiresAt: now() - 1 }), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(store.export(person.id, { ...web, subject: randomUUID() }), refusal(401, 'account_session_unauthorized'));
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [person.id]);
    await assert.rejects(store.export(person.id, web), refusal(403, 'identity_suspended'));
  } finally { await f.close(); }
});
