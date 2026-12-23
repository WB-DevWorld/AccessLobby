import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountResponsibilitiesStore } from '../src/account-responsibilities.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://responsibilities.fixture.invalid/realms/owned';
  const actor = () => ({ issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 });
  const identities = new PostgresIdentityStore(f.pool), web = actor(), otherWeb = actor();
  const person = await identities.resolve(web), other = await identities.resolve(otherWeb);
  const organization = async (name: string, members: [string, string, string?][], status = 'active') => {
    const id = randomUUID();
    await f.pool.query('INSERT INTO organizations(id,name,status,created_by) VALUES($1,$2,$3,$4)', [id, name, status, other.id]);
    for (const [member, role, state = 'active'] of members) await f.pool.query(
      `INSERT INTO organization_memberships(organization_id,person_id,role,status,ended_at) VALUES($1,$2,$3,$4,CASE WHEN $4='active' THEN NULL ELSE now() END)`,
      [id, member, role, state]);
    return id;
  };
  const application = async (name: string, owner: string, status = 'requested', organizationId: string | null = null) => {
    const id = randomUUID();
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,origin_challenge,status,visibility,admission)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'hidden','grant_required')`, [id, `app-${id.slice(0, 8)}`, name, owner, organizationId,
      'https://app.example.test/callback', 'https://app.example.test/', randomUUID(), status]);
    return id;
  };
  return { f, web, otherWeb, person, other, organization, application, store: new AccountResponsibilitiesStore(f.pool) };
}

test('lists what a person owns or manages, says when they are the only owner, and leaves the rest out', async () => {
  const { f, web, otherWeb, person, other, organization, application, store } = await fixture();
  try {
    const alone = await organization('Alpha', [[person.id, 'owner'], [other.id, 'administrator']]);
    const shared = await organization('beta', [[person.id, 'owner'], [other.id, 'owner']]);
    const formerOwner = await organization('Gamma', [[person.id, 'owner'], [other.id, 'owner', 'left']]);
    const managed = await organization('Delta', [[person.id, 'administrator'], [other.id, 'owner']]);
    await organization('Member only', [[person.id, 'member'], [other.id, 'owner']]);
    await organization('Already left', [[person.id, 'owner', 'left'], [other.id, 'owner']]);
    await organization('Suspended', [[person.id, 'owner']], 'suspended');
    const mine = await application('My app', person.id);
    await application('Cancelled app', person.id, 'cancelled');
    await application('Company app', person.id, 'requested', shared);
    await application('Their app', other.id);
    await f.pool.query(`INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'support_reader','TEST-ROLE-1')`, [person.id]);

    const result = await store.responsibilities(person.id, web);
    assert.equal(result.contract, 'accesslobby.account-responsibilities.v0.1');
    assert.equal(result.truncated, false);
    assert.deepEqual(result.organizations.map(item => [item.id, item.role, item.soleOwner, item.applicationCount]), [
      [alone, 'owner', true, 0], [shared, 'owner', false, 1], [managed, 'administrator', false, 0], [formerOwner, 'owner', true, 0]]);
    assert.deepEqual(result.applications.map(item => item.id), [mine]);
    assert.deepEqual(result.operatorRoles, ['support_reader']);
    const theirs = await store.responsibilities(other.id, otherWeb);
    assert.deepEqual(theirs.applications.map(item => item.name), ['Their app']);
    assert.deepEqual(theirs.operatorRoles, []);
  } finally { await f.close(); }
});

test('only the person\'s own current AccessLobby browser session may read it', async () => {
  const { f, web, otherWeb, person, store } = await fixture();
  try {
    const refused = (code: string, status: number) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
    await assert.rejects(store.responsibilities(person.id, { ...web, client: 'matlao-web' }), refused('account_session_unauthorized', 401));
    await assert.rejects(store.responsibilities(person.id, otherWeb), refused('account_session_unauthorized', 401));
    await assert.rejects(store.responsibilities(person.id, { ...web, expiresAt: now() - 1 }), refused('account_session_unauthorized', 401));
    await f.pool.query(`UPDATE persons SET status='suspended' WHERE id=$1`, [person.id]);
    await assert.rejects(store.responsibilities(person.id, web), refused('identity_suspended', 403));
  } finally { await f.close(); }
});
