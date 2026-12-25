import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { AccountDeletionStore, AdminDeletionRequestsStore } from '../src/account-deletion.js';
import { ApplicationStore } from '../src/applications.js';
import { companyTerms } from '../src/company-checks.js';
import { ExternalIdentityStore } from '../src/external-identities.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { migrationFiles } from '../src/migration-files.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationInstallationStore } from '../src/organization-installations.js';
import { OrganizationSharingStore } from '../src/organization-sharing.js';
import { OrganizationStore } from '../src/organizations.js';
import { PersonControlStore } from '../src/person-controls.js';
import { parseRestoreRecord, restoreRecordContract } from '../src/restore-record.js';
import { grantRuntimeAccess } from '../src/runtime-role.js';
import { SharingPermissionStore } from '../src/sharing-permissions.js';
import { testRuntimeRole } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);

/**
 * Two real databases: one that goes on after the backup, and the backup put
 * back. PostgreSQL copies the whole database as the backup. With
 * RESTORE_REHEARSAL_TOOLS=pg_dump, pg_dump and pg_restore make and restore it.
 */
async function databases() {
  const source = process.env.TEST_DATABASE_URL;
  if (!source) throw new Error('TEST_DATABASE_URL is required');
  const name = `alrestore_${randomBytes(6).toString('hex')}`, copy = `${name}_backup`, admin = new Pool({ connectionString: source, max: 1 });
  const url = (database: string) => { const value = new URL(source); value.pathname = `/${database}`; if (testRuntimeRole) value.searchParams.set('options', `-c role=${testRuntimeRole}`); return value.href; };
  const pools: Pool[] = [], open = (database: string) => { const pool = new Pool({ connectionString: url(database), max: 5 }); pool.on('error', () => {}); pools.push(pool); return pool; };
  await admin.query(`CREATE DATABASE ${name}`);
  const owner = new URL(source); owner.pathname = `/${name}`;
  const migrator = new Pool({ connectionString: owner.href, max: 1 }), client = await migrator.connect();
  try {
    for (const file of migrationFiles) await client.query(readFileSync(fileURLToPath(new URL(`../migrations/${file}`, import.meta.url)), 'utf8'));
    if (testRuntimeRole) {
      await client.query(`DO $$ BEGIN CREATE ROLE ${testRuntimeRole} NOLOGIN NOINHERIT; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
      await grantRuntimeAccess(client, testRuntimeRole, 'public', { connect: false });
    }
  } finally { client.release(); await migrator.end(); }
  return { live: open(name),
    /** The copy needs a database without connections, as a quiet moment. */
    backup: async (live: Pool) => { await live.end(); pools.splice(pools.indexOf(live), 1);
      if (process.env.RESTORE_REHEARSAL_TOOLS === 'pg_dump') {
        // The tools of a real backup, where they match the server's version.
        await admin.query(`CREATE DATABASE ${copy}`);
        const plain = (database: string) => { const value = new URL(source); value.pathname = `/${database}`; return value.href; };
        const dump = spawnSync('pg_dump', ['-Fc', '--no-owner', '--no-acl', plain(name)], { maxBuffer: 1 << 28 });
        const restore = spawnSync('pg_restore', ['--no-owner', '--exit-on-error', '-d', plain(copy)], { input: dump.stdout });
        if (dump.status || restore.status) throw new Error(`pg_dump or pg_restore failed: ${dump.stderr}${restore.stderr}`);
      } else await admin.query(`CREATE DATABASE ${copy} TEMPLATE ${name}`);
      return { live: open(name), restored: open(copy) };
    },
    cli: (which: 'live' | 'restored', args: string[], input = '') => spawnSync(process.execPath, ['--import', 'tsx', 'src/restore-record-cli.ts', ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8', input, env: { ...process.env, DATABASE_URL: url(which === 'live' ? name : copy) } }),
    close: async () => { await Promise.all(pools.map(pool => pool.end())); for (const database of [name, copy]) await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`); await admin.end(); } };
}

test('a record that is cut short, or is something else, is refused', () => {
  const record = { contract: restoreRecordContract, takenAt: '2026-12-24T10:00:00.123456+00:00', sharing: [], organizations: [], agents: [], suspended: [], deletions: [] };
  assert.deepEqual(parseRestoreRecord(JSON.stringify(record)), record);
  for (const bad of ['', 'null', JSON.stringify(record).slice(0, -5), JSON.stringify({ ...record, contract: 'other' }), JSON.stringify({ ...record, deletions: undefined }), JSON.stringify({ ...record, takenAt: 'yesterday' })]) {
    assert.throws(() => parseRestoreRecord(bad), /invalid_restore_record/);
  }
});

test('rehearsal: what people stopped after the backup stays stopped after it is put back', { timeout: 120_000 }, async () => {
  const rig = await databases();
  try {
    let pool = rig.live;
    const signIn = async (...roles: string[]) => {
      const actor = { issuer: 'https://restore.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 600 };
      const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
      for (const role of roles) await manageOperatorRole(pool, id, 'grant', role, 'restore-rehearsal-fixture');
      return { actor, id };
    };
    type Person = Awaited<ReturnType<typeof signIn>>;
    const stores = () => { const operators = new OperatorStore(pool); return { sharing: new SharingPermissionStore(pool, operators), company: new OrganizationSharingStore(pool, operators),
      deletion: new AccountDeletionStore(pool), deletions: new AdminDeletionRequestsStore(pool, operators), people: new PersonControlStore(pool, operators) }; };

    // Before the backup: a checked outside company, its app, a customer organization, and people who allowed the app.
    const seller = await signIn(), boss = await signIn(), reviewer = await signIn('application_reviewer'), operator = await signIn('identity_operator');
    const [stops, keeps, returns, member, asksThenGone, asksThenStays, gone, blocked, unblocked, wasOperator] = await Promise.all(Array.from({ length: 10 }, () => signIn())) as [Person, Person, Person, Person, Person, Person, Person, Person, Person, Person];
    const organizations = new OrganizationStore(pool), company = await organizations.create(seller.id, 'Outside Tools'), customer = await organizations.create(boss.id, 'Customer Clinic');
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [customer.id, member.id]);
    const { id: app } = await new ApplicationStore(pool, ['accesslobby-web']).request(seller.id, { clientId: 'work-tools', name: 'Work tools', redirectUri: 'https://tools.example.test/callback',
      logoutUri: 'https://tools.example.test/', visibility: 'discoverable', admission: 'authenticated_open', organizationId: company.id });
    await pool.query("UPDATE applications SET trust_class='external',origin_verified_at=now(),origin_verified_host='tools.example.test' WHERE id=$1", [app]);
    await pool.query("UPDATE applications SET status='active',activated_at=now() WHERE id=$1", [app]);
    await new ExternalIdentityStore(pool).register(app);
    let s = stores();
    await s.company.submit(seller.id, seller.actor, company.id, { legalName: 'Outside Tools Limited', website: 'example.test', privacyNoticeUrl: 'https://example.test/privacy', privacyContact: 'privacy@example.test', acceptedTerms: companyTerms.version });
    await s.company.review(reviewer.id, (await s.company.queue(reviewer.id, reviewer.actor)).checks[0]!.id, { decision: 'approved', reference: 'ticket:0' }, reviewer.actor);
    const proposed = await s.sharing.propose(seller.id, seller.actor, app, { purposeCode: 'sign_in', purpose: 'Open your team’s workspace.', name: 'none', email: 'optional', work: 'optional', neededReason: null });
    await s.sharing.review(reviewer.id, proposed.id, { decision: 'approved', reference: 'ticket:1' }, reviewer.actor);
    const installations = new OrganizationInstallationStore(pool), offered = (await installations.offer(seller.id, app, { customerOrganizationId: customer.id }, seller.actor)).installation;
    await installations.decide(boss.id, offered.id, { decision: 'accept', expectedRevision: offered.revision, workspaceBindingRef: 'clinic-42' }, boss.actor);
    const organizationDecides = async (choice: 'allowed' | 'withdrawn') => {
      const request = (await s.company.outsideApps(boss.id, boss.actor, customer.id)).applications[0]!.requests[0]!;
      return s.company.decideForOrganization(boss.id, boss.actor, customer.id, { applicationId: app, purposeCode: 'sign_in', requestId: request.requestId, wordingHash: request.wordingHash, choice });
    };
    const allow = async (who: Person, organizationId: string | null = null) => {
      const screen = await s.sharing.screen(who.id, who.actor, app, 'sign_in');
      await s.sharing.decide(who.id, who.actor, app, 'sign_in', { requestId: screen.requestId, wordingHash: screen.wordingHash, choice: 'allowed', name: false, email: true, organizationId });
    };
    await organizationDecides('allowed');
    for (const who of [stops, keeps, returns]) await allow(who);
    await allow(member, customer.id);
    const agent = randomUUID(), permission = randomUUID();
    await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_person_id,created_by,responsible_person_id,expires_at,status,decided_by,decided_at,decision_reference)
      VALUES($1,'ai_agent','Helper','Reads orders for people who ask.',$2,$2,$2,now()+interval '30 days','approved',$3,now(),'ticket:2')`, [agent, seller.id, reviewer.id]);
    await pool.query("INSERT INTO person_agent_permissions(id,person_id,machine_identity_id,application_id,access,expires_at) VALUES($1,$2,$3,$4,'read',now()+interval '30 days')", [permission, stops.id, agent, app]);
    await s.deletion.request(asksThenGone.id, asksThenGone.actor, { confirm: true });
    const kept = (await s.deletion.request(asksThenStays.id, asksThenStays.actor, { confirm: true })).request.id;
    const person = async (id: string, status: string) => s.people.change(operator.id, id, { status, expectedVersion: (await s.people.detail(operator.id, id)).person.statusVersion, reference: 'ticket:person' });
    await person(unblocked.id, 'suspended');
    await manageOperatorRole(pool, wasOperator.id, 'grant', 'support_reader', 'restore-rehearsal-fixture');

    const both = await rig.backup(pool); pool = both.live; s = stores();

    // After the backup: people stop, change their minds, and accounts are closed.
    await s.sharing.withdraw(stops.id, stops.actor, app, 'sign_in');
    await s.sharing.withdraw(returns.id, returns.actor, app, 'sign_in'); await allow(returns);
    await organizationDecides('withdrawn');
    await pool.query("UPDATE person_agent_permissions SET ended_at=clock_timestamp(),end_reason='stopped' WHERE id=$1", [permission]);
    const close = async (who: Person) => { const id = (await s.deletion.status(who.id, who.actor)).request!.id; await s.deletions.decide(operator.id, id, { decision: 'completed', reference: 'ticket:delete' }); return id; };
    const goneRequest = await close(asksThenGone);
    await s.deletion.cancel(asksThenStays.id, asksThenStays.actor, { requestId: kept });
    await s.deletion.request(gone.id, gone.actor, { confirm: true }); await close(gone);
    await person(blocked.id, 'suspended'); await person(unblocked.id, 'active');
    await manageOperatorRole(pool, wasOperator.id, 'revoke', 'support_reader', 'restore-rehearsal-fixture'); await person(wasOperator.id, 'suspended');
    const late = await signIn(); await allow(late); await s.sharing.withdraw(late.id, late.actor, app, 'sign_in');

    const taken = rig.cli('live', ['take']);
    assert.equal(taken.status, 0, taken.stderr);
    assert.doesNotMatch(taken.stdout, /Clinic|Tools|example|@/, 'the record holds no names or addresses');

    // The backup is put back: without the record, everything above is undone.
    pool = both.restored; s = stores();
    const release = async (who: Person) => { const answer = await s.sharing.release(who.id, app, 'sign_in'); return [answer.state, answer.email, answer.work !== null]; };
    assert.deepEqual([await release(stops), await release(member)], [['allowed', true, false], ['allowed', true, true]]);

    const options = ['--operator', operator.id, '--reference', 'ticket:restore'];
    for (const [args, code] of [[['apply'], 'invalid_restore_options'], [['apply', '--operator', reviewer.id, '--reference', 'ticket:restore'], 'identity_operator_required'], [['check', '--operator', operator.id, '--reference', 'free text'], 'invalid_restore_options']] as const) {
      const refused = rig.cli('restored', [...args], taken.stdout);
      assert.equal(refused.status, 1); assert.equal(refused.stderr.trim(), `restore_record_failed: ${code}`); assert.equal(refused.stdout, '');
    }
    assert.match(rig.cli('restored', ['apply', ...options], taken.stdout.slice(0, -20)).stderr, /invalid_restore_record/);

    const expected = { sharingStopped: 1, organizationSharingStopped: 1, agentPermissionsEnded: 1, peopleSuspended: 3, deletionRequestsAdded: 1, deletionRequestsClosed: 3 };
    const check = JSON.parse(rig.cli('restored', ['check', ...options], taken.stdout).stdout);
    assert.deepEqual(check.changes, expected); assert.equal(check.applied, false);
    assert.deepEqual(await release(stops), ['allowed', true, false], 'checking changes nothing');

    const applied = rig.cli('restored', ['apply', ...options], taken.stdout), result = JSON.parse(applied.stdout);
    assert.deepEqual(result.changes, expected); assert.equal(result.applied, true); assert.equal(result.peopleNotInBackup, 1);
    assert.deepEqual(result.needsAttention, [{ kind: 'current_operator', personId: wasOperator.id, deletionRequestId: null }]);

    assert.deepEqual(await release(stops), ['withdrawn', false, false]);
    assert.deepEqual(await release(keeps), ['allowed', true, false]); assert.deepEqual(await release(returns), ['allowed', true, false]);
    assert.deepEqual(await release(member), ['allowed', true, false], 'the member still shares the email address, no longer the work details');
    const dates = async (from: Pool) => (await from.query("SELECT decided_at::text FROM sharing_decisions WHERE person_id=$1 AND choice='withdrawn'", [stops.id])).rows;
    assert.deepEqual(await dates(both.restored), await dates(both.live), 'the 30 days to delete count from the day the person stopped');
    assert.deepEqual((await pool.query('SELECT person_id FROM external_session_endings ORDER BY person_id')).rows.map(row => row.person_id), [stops.id, member.id].sort());
    assert.equal((await pool.query('SELECT end_reason FROM person_agent_permissions WHERE id=$1', [permission])).rows[0].end_reason, 'stopped');
    const status = async (who: Person) => (await pool.query('SELECT status FROM persons WHERE id=$1', [who.id])).rows[0].status;
    assert.deepEqual(await Promise.all([asksThenGone, gone, blocked, asksThenStays, wasOperator, unblocked].map(status)), ['suspended', 'suspended', 'suspended', 'active', 'active', 'suspended']);
    assert.deepEqual((await pool.query('SELECT status,count(*)::int AS count FROM account_deletion_requests GROUP BY status ORDER BY status')).rows, [{ status: 'cancelled', count: 1 }, { status: 'completed', count: 2 }]);
    // The restored sign-in service holds the account again, so its removal waits for an operator.
    assert.equal((await s.deletions.list(operator.id, { status: 'unverified' })).requests.find(item => item.id === goneRequest)?.fulfilment?.state, 'iam_pending');

    const again = JSON.parse(rig.cli('restored', ['apply', ...options], taken.stdout).stdout);
    assert.deepEqual(Object.values(again.changes), [0, 0, 0, 0, 0, 0], 'a repeat changes nothing');
    // Someone who agrees again afterwards is not stopped by the old record.
    await allow(stops);
    assert.equal(JSON.parse(rig.cli('restored', ['apply', ...options], taken.stdout).stdout).changes.sharingStopped, 0);
    assert.deepEqual(await release(stops), ['allowed', true, false]);
  } finally { await rig.close(); }
});
