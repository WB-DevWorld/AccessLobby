import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { suspendForDeletion } from '../src/account-deletion.js';
import { AccountExportStore } from '../src/account-export.js';
import { ApplicationGrantsStore } from '../src/application-grants.js';
import { AuditToolsStore } from '../src/audit-tools.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorAccessDirectoryStore } from '../src/operator-access-directory.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationInspectionStore } from '../src/organization-inspection.js';
import { accountName, idsIn, PersonNamesStore, withPersonNames } from '../src/person-names.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

test('a name comes only from a token that speaks about names, and never carries contact details', () => {
  assert.equal(accountName({ sub: 'x' }), undefined, 'a token without the profile says nothing');
  assert.equal(accountName({ preferred_username: 'ama@example.test' }), null, 'a username is never shown as a name');
  assert.equal(accountName({ name: ' Ama Mensah ' }), 'Ama Mensah');
  for (const name of ['', 'A', 7, 'Win at www.example.test', 'ama@example.test', 'Call 024 123 4567', 'Ama\u202eMensah', 'x'.repeat(81)]) assert.equal(accountName({ name }), null);
});

test('IDs are collected wherever they stand in an answer', () => {
  const [a, b] = [randomUUID(), randomUUID()];
  assert.deepEqual([...idsIn({ contract: 'x', rows: [{ by: a.toUpperCase(), note: `see ${b}` }], more: { deep: [b] }, n: 1, none: null })], [a, b]);
});

async function fixture() {
  const f = await openIsolatedDatabase(), identities = new PostgresIdentityStore(f.pool), names = new PersonNamesStore(f.pool), operators = new OperatorStore(f.pool);
  const signIn = async (name?: string | null) => {
    const now = Math.floor(Date.now() / 1000);
    const auth: AuthenticatedSubject = { issuer: 'https://iam.names.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web',
      sid: randomUUID(), issuedAt: now - 1, expiresAt: now + 300, ...(name === undefined ? {} : { accountName: name }) };
    const { id } = await identities.resolve(auth);
    await names.record(id, auth);
    return { id, auth };
  };
  const stored = async (id: string) => (await f.pool.query<{ name: string }>('SELECT name FROM person_names WHERE person_id=$1', [id])).rows[0]?.name;
  const operator = await signIn('Olu Operator');
  await f.pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'identity_operator','test-grant')", [operator.id]);
  return { ...f, names, operators, signIn, stored, operator };
}

test('the copy follows the account: changed, removed, kept when a token is silent, and gone when the account closes', async () => {
  const f = await fixture(); try {
    const ama = await f.signIn('Ama Mensah');
    assert.equal(await f.stored(ama.id), 'Ama Mensah');
    await f.names.record(ama.id, { ...ama.auth, accountName: undefined }); assert.equal(await f.stored(ama.id), 'Ama Mensah');
    await f.names.record(ama.id, { ...ama.auth, accountName: 'Ama Boateng' }); assert.equal(await f.stored(ama.id), 'Ama Boateng');
    const file = await new AccountExportStore(f.pool).export(ama.id, ama.auth);
    assert.equal(file.nameShownToOperatorsAndAppManagers?.name, 'Ama Boateng');
    await f.names.record(ama.id, { ...ama.auth, accountName: null }); assert.equal(await f.stored(ama.id), undefined);
    await f.names.record(ama.id, ama.auth);
    const db = await f.pool.connect();
    try { await suspendForDeletion(db, ama.id, 'active', f.operator.id, 'test-close'); } finally { db.release(); }
    assert.equal(await f.stored(ama.id), undefined);
    await f.names.record(ama.id, ama.auth);
    assert.equal(await f.stored(ama.id), undefined, 'a visit still under way does not bring the name back');
  } finally { await f.close(); }
});

test('operators read names beside IDs, search by them and page through them in order', async () => {
  const f = await fixture(); try {
    const kwame = await f.signIn('Kwame Asare'), ama = await f.signIn('ama Boateng'), nobody = await f.signIn();
    const answer = await withPersonNames(f.pool, { contract: 'x', requestedBy: ama.id, items: [{ personId: nobody.id }, { actor: kwame.id }] }) as { personNames: object[] };
    assert.deepEqual(new Set(answer.personNames.map(item => JSON.stringify(item))), new Set([{ personId: ama.id, name: 'ama Boateng' }, { personId: kwame.id, name: 'Kwame Asare' }].map(item => JSON.stringify(item))));
    assert.deepEqual(await withPersonNames(f.pool, null), null);

    const found = async (q: string) => (await f.operators.people(f.operator.id, q, undefined, undefined, f.operator.auth)).people.map(item => item.id);
    assert.deepEqual(await found(''), [ama.id, kwame.id, f.operator.id, nobody.id], 'by name, and those without one last');
    assert.deepEqual(await found('ASARE'), [kwame.id]); assert.deepEqual(await found(nobody.id.slice(0, 8)), [nobody.id]);
    assert.deepEqual(await found('%%'), []); await assert.rejects(found('a'), code(400, 'invalid_admin_search'));

    await f.pool.query('INSERT INTO persons(id,status) SELECT gen_random_uuid(),$1 FROM generate_series(1,40)', ['active']);
    await f.pool.query(`INSERT INTO person_names(person_id,name) SELECT id,'Same Name' FROM persons WHERE id<>ALL($1::uuid[]) ORDER BY id LIMIT 30`,
      [[kwame.id, ama.id, nobody.id, f.operator.id]]);
    const seen: string[] = []; let after: string | undefined;
    do { const page = await f.operators.people(f.operator.id, '', after, undefined, f.operator.auth); seen.push(...page.people.map(item => item.id)); after = page.nextCursor ?? undefined; } while (after);
    assert.equal(seen.length, 44); assert.equal(new Set(seen).size, 44, 'no person is skipped or repeated between pages');

    const directory = new OperatorAccessDirectoryStore(f.pool);
    const listed = async (q: string) => (await directory.list(f.operator.id, f.operator.auth, { q })).operators.map(item => item.personId);
    assert.deepEqual(await listed('olu'), [f.operator.id]); assert.deepEqual(await listed('Asare'), []);

    const audit = new AuditToolsStore(f.pool, f.operators);
    await f.pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,'person.suspended','person',$2,'test-case')`, [f.operator.id, ama.id]);
    assert.equal((await audit.list(f.operator.id, { actorName: 'olu' }, f.operator.auth)).events.length, 1);
    assert.equal((await audit.list(f.operator.id, { actorName: 'kwame' }, f.operator.auth)).events.length, 0);
    assert.match((await audit.export(f.operator.id, {}, f.operator.auth)).csv, /"test-case","Olu Operator","ama Boateng"\r\n$/);

    const organization = randomUUID();
    await f.pool.query("INSERT INTO organizations(id,name,status,created_by) VALUES($1,'Names Ltd','active',$2)", [organization, ama.id]);
    for (const [person, role] of [[ama, 'owner'], [kwame, 'member'], [nobody, 'member']] as const) {
      await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [organization, person.id, role]);
    }
    const members = async (query: object) => (await new OrganizationInspectionStore(f.pool, f.operators).members(f.operator.id, organization, query, f.operator.auth)).members.map(item => item.personId);
    assert.deepEqual(await members({}), [ama.id, kwame.id, nobody.id]); assert.deepEqual(await members({ after: ama.id }), [kwame.id, nobody.id]);
    assert.deepEqual(await members({ name: 'asa' }), [kwame.id]);
  } finally { await f.close(); }
});

test('an app’s managers see the names of people who use the app or asked to, and typing an ID reveals nobody', async () => {
  const f = await fixture(); try {
    const owner = await f.signIn('Esi Owner'), user = await f.signIn('Kofi User'), asked = await f.signIn('Real Name'), given = await f.signIn('Private Person'), left = await f.signIn('Left Again');
    const app = randomUUID();
    await f.pool.query(`INSERT INTO applications(id,client_id,name,redirect_uri,logout_uri,owner_person_id,status,trust_class,admission,visibility,origin_challenge,activated_at,origin_verified_at,origin_verified_host)
      VALUES($1,'names-app','Names App','https://names.example.test/callback','https://names.example.test/',$2,'active','first_party','grant_required','hidden','private-challenge',now(),now(),'names.example.test')`, [app, owner.id]);
    for (const person of [user, asked, given, left]) await f.pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)", [app, person.id, owner.id]);
    await f.pool.query("INSERT INTO person_application_connections(person_id,client_id) VALUES($1,'names-app')", [user.id]);
    await f.pool.query("INSERT INTO person_application_connections(person_id,client_id,disconnected_at) VALUES($1,'names-app',now())", [left.id]);
    await f.pool.query("INSERT INTO application_entry_requests(application_id,person_id,name,requested_at) VALUES($1,$2,'Typed Name',now()-interval '1 hour')", [app, asked.id]);
    const store = new ApplicationGrantsStore(f.pool), list = async (q?: string, after?: string) => (await store.list(owner.id, app, after, owner.auth, q)).grants.map(row => [row.personId, row.name, row.signedIn]);
    const unnamed = [[given.id, null, false], [left.id, null, false]].sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1);
    assert.deepEqual(await list(), [[user.id, 'Kofi User', true], [asked.id, 'Typed Name', false], ...unnamed]);
    assert.deepEqual(await list(undefined, asked.id), unnamed);
    assert.deepEqual(await list('typed'), [[asked.id, 'Typed Name', false]]);
    assert.deepEqual(await list('Private'), [], 'a search does not tell either');
    await assert.rejects(list('x'), code(400, 'invalid_grant_search'));
    const { csv } = await store.export(owner.id, app, owner.auth);
    assert.match(csv, /"Kofi User"\r\n/); assert.doesNotMatch(csv, /Private Person|Left Again|Real Name/);
  } finally { await f.close(); }
});
