import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { MachineIdentityStore } from '../src/machine-identities.js';
import { OperatorError } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { parseStandingQuestion, standing, standingLimit } from '../src/standing.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const denied = fails(403, 'machine_access_denied');

test('a standing question is complete and bounded', () => {
  const id = randomUUID();
  assert.deepEqual(parseStandingQuestion({ clientId: 'app', people: [id.toUpperCase()] }), { clientId: 'app', people: [id], memberships: [], organizations: null });
  assert.deepEqual(parseStandingQuestion({ clientId: 'app', organizations: [id.toUpperCase()] }).organizations, [id]);
  const many = Array.from({ length: standingLimit }, () => id);
  assert.equal(parseStandingQuestion({ clientId: 'app', people: many }).people.length, standingLimit);
  for (const bad of [null, [], {}, { clientId: 'app' }, { clientId: 'app', people: [] }, { clientId: 'app', people: ['x'] }, { clientId: 'app', people: id },
    { clientId: 'APP!', people: [id] }, { people: [id] }, { clientId: 'app', people: [id], extra: 1 }, { clientId: 'app', people: many, memberships: [{ personId: id, organizationId: id }] },
    { clientId: 'app', memberships: [{ personId: id }] }, { clientId: 'app', memberships: [{ personId: id, organizationId: id, role: 'owner' }] }, { clientId: 'app', memberships: [null] },
    { clientId: 'app', organizations: [] }, { clientId: 'app', organizations: id }, { clientId: 'app', organizations: ['x'] }, { clientId: 'app', people: many, organizations: [id] }]) {
    assert.throws(() => parseStandingQuestion(bad), fails(400, 'invalid_standing_query'), JSON.stringify(bad)?.slice(0, 80));
  }
});

test('an app\'s own service learns only what stands for people the app already knows', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const signIn = async () => {
      const actor = { issuer: 'https://standing.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, person, stranger, operator] = [await signIn(), await signIn(), await signIn(), await signIn()];
    const app = async (clientId: string, manager: string) => {
      const id = randomUUID();
      await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
          activated_at,origin_verified_at,origin_verified_host,review_reference)
        VALUES($1,$2,$2,$3,$4,$5,'hidden','authenticated_open',$6,'active','first_party',now(),now(),$7,'test:standing')`,
      [id, clientId, manager, `https://${clientId}.example.test/callback`, `https://${clientId}.example.test/`, randomBytes(32).toString('hex'), `${clientId}.example.test`]);
      return id;
    };
    const files = await app('files', owner.id);
    await app('other', stranger.id);
    const service = async (kind: string) => {
      const id = (await new MachineIdentityStore(pool).create(owner.id, owner.actor, { kind, name: `Files ${kind}`, purpose: 'Checks who still belongs.', organizationId: null, days: 90,
        applications: [{ id: files, access: 'read' }] })).identity.id;
      await pool.query(`UPDATE machine_identities SET status='approved',decided_by=$2,decided_at=now(),decision_reference='ticket:1',version=version+1 WHERE id=$1`, [id, operator.id]);
      await pool.query(`INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by,status,ready_at) VALUES($1,'{}',$2,$3,'ready',now()-interval '1 minute')`,
        [id, randomBytes(32).toString('base64url'), owner.id]);
      return { identityId: id, issuedAt: now() };
    };
    const server = await service('service'), agent = await service('ai_agent');
    const organizations = new OrganizationStore(pool);
    const [team, secret] = [await organizations.create(stranger.id, 'Team'), await organizations.create(stranger.id, 'Secret club')];
    for (const organization of [team, secret]) {
      await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')`, [organization.id, person.id]);
    }
    const connections = new AccountConnectionsStore(pool);
    await connections.record(person.id, { issuer: 'x', subject: 'x', client: 'files', issuedAt: now() } as never);
    let version = 0;
    const choose = (organizationId: string | null) => pool.query('INSERT INTO person_application_organization_choices(person_id,client_id,version,organization_id) VALUES($1,$2,$3,$4)',
      [person.id, 'files', ++version, organizationId]);
    const about = async (...ids: string[]) => {
      const answer = await standing(pool, server, { clientId: 'files', organizations: ids });
      assert.deepEqual(answer.organizations!.map(item => item.id), ids, 'answers come in the order asked');
      return answer.organizations!.map(item => item.standing);
    };
    const ask = async (organizationId = team.id, personId = person.id) => {
      const answer = await standing(pool, server, { clientId: 'files', people: [personId], memberships: [{ personId, organizationId }] });
      return [answer.people[0]!.standing, answer.memberships[0]!.standing];
    };

    // Who may ask: this app's own service, for this app only.
    await assert.rejects(standing(pool, agent, { clientId: 'files', people: [person.id] }), denied);
    await assert.rejects(standing(pool, server, { clientId: 'other', people: [person.id] }), denied);

    // Someone the app never met and someone who does not exist look the same.
    assert.deepEqual(await ask(team.id, stranger.id), ['unknown', 'unknown']);
    assert.deepEqual(await ask(team.id, randomUUID()), ['unknown', 'unknown']);
    // A membership the person did not share is not given away.
    assert.deepEqual(await ask(), ['active', 'unknown']);
    // STD-002: an organization nobody shared with the app looks like one that does not exist.
    assert.deepEqual(await about(team.id, randomUUID()), ['unknown', 'unknown']);
    await choose(team.id);
    assert.deepEqual(await about(secret.id, team.id), ['unknown', 'active']);
    await assert.rejects(standing(pool, server, { clientId: 'other', organizations: [team.id] }), denied);
    assert.equal(Object.hasOwn(await standing(pool, server, { clientId: 'files', people: [person.id] }), 'organizations'), false, 'older questions keep their answer');
    assert.deepEqual(await ask(), ['active', 'active']);
    assert.deepEqual(await ask(secret.id), ['active', 'unknown']);
    await choose(null);
    assert.deepEqual(await ask(), ['active', 'not_shared']);
    assert.deepEqual(await about(team.id), ['not_shared']);
    await choose(team.id);

    await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [team.id]);
    assert.deepEqual(await ask(), ['active', 'suspended']);
    assert.deepEqual(await about(team.id), ['suspended'], 'nobody has to be signed in');
    // OWN-006: frozen for want of a second owner is no suspension, until an operator suspends it as well.
    await pool.query('UPDATE organizations SET owners_frozen_at=now() WHERE id=$1', [team.id]);
    assert.deepEqual(await about(team.id), ['frozen']);
    assert.deepEqual(await ask(), ['active', 'suspended'], 'memberships keep the values older apps know');
    await pool.query(`INSERT INTO organization_standing_changes(organization_id,version,status,reason,reference,changed_by) VALUES($1,1,'suspended','fraud','case:1',$2)`, [team.id, operator.id]);
    assert.deepEqual(await about(team.id), ['suspended'], 'a suspension comes before a freeze');
    await pool.query('UPDATE organizations SET owners_frozen_at=NULL WHERE id=$1', [team.id]);
    await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [team.id]);
    await pool.query("UPDATE persons SET status='suspended',status_version=status_version+1 WHERE id=$1", [person.id]);
    assert.deepEqual(await ask(), ['suspended', 'suspended'], 'A suspension never reads as closed or ended');
    assert.deepEqual(await about(team.id), ['active'], 'a suspended person is not a suspended organization');
    await pool.query("UPDATE persons SET status='active',status_version=status_version+1 WHERE id=$1", [person.id]);

    await organizations.leaveOrRemove(stranger.id, team.id, person.id);
    const left = await standing(pool, server, { clientId: 'files', memberships: [{ personId: person.id, organizationId: team.id }] });
    assert.deepEqual([left.people, left.memberships[0]!.standing], [[], 'ended']);
    assert(left.memberships[0]!.endedAt);
    assert.deepEqual(await about(team.id), ['not_shared'], 'the only person who shared it left');
    await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [team.id]);
    assert.deepEqual(await about(team.id), ['not_shared'], 'its state is no longer told');
    await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [team.id]);

    // Disconnecting ends the answers, except that a deleted account is still told.
    await pool.query('UPDATE person_application_connections SET disconnected_at=now() WHERE person_id=$1', [person.id]);
    assert.deepEqual(await ask(), ['unknown', 'unknown']);
    const request = randomUUID();
    await pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [request, person.id]);
    assert.deepEqual(await ask(), ['unknown', 'unknown'], 'A request alone changes nothing');
    await pool.query("UPDATE persons SET status='suspended',status_version=status_version+1 WHERE id=$1", [person.id]);
    await pool.query("UPDATE account_deletion_requests SET status='completed',closed_at=now(),closed_by=$2,reference='ticket:2' WHERE id=$1", [request, operator.id]);
    const closed = await standing(pool, server, { clientId: 'files', people: [stranger.id, person.id], memberships: [{ personId: person.id, organizationId: team.id }] });
    assert.deepEqual(closed.people.map(item => [item.id, item.standing, item.closedAt !== null]), [[stranger.id, 'unknown', false], [person.id, 'closed', true]]);
    assert.equal(closed.memberships[0]!.standing, 'ended');
    assert(!JSON.stringify(closed).includes('ticket'), 'No reason or reference is given');
  } finally { await close(); }
});
