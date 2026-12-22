import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { ApplicationSignupStore } from '../src/application-signup.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { PlatformRegistrationStore } from '../src/platform-registration.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import type { AuthenticatedSubject } from '../src/auth.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const appFails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const opFails = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;

async function people(pool: import('pg').Pool, count: number) {
  const ids = Array.from({ length: count }, () => randomUUID());
  for (const id of ids) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  return ids;
}

async function activeApp(apps: ApplicationStore, pool: import('pg').Pool, owner: string, admission: 'authenticated_open' | 'grant_required') {
  const clientId = `signup-${randomUUID().slice(0, 8)}`;
  const app = await apps.request(owner, { clientId, name: 'Sign-up pilot', redirectUri: `https://${clientId}.example.test/callback`,
    logoutUri: `https://${clientId}.example.test/`, visibility: 'discoverable', admission });
  await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
  return { id: app.id, clientId };
}

test('a closed app sign-up keeps new people out while members and grant holders still enter', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const apps = new ApplicationStore(pool, ['accesslobby-web']);
  const operators = new OperatorStore(pool);
  const signup = new ApplicationSignupStore(pool, operators);
  const [owner, member, newcomer, invited, stranger] = await people(pool, 5) as [string, string, string, string, string];
  try {
    const open = await activeApp(apps, pool, owner, 'authenticated_open');
    // Default: open. The owner sees it, a stranger cannot.
    const detail = await signup.ownerDetail(owner, open.id);
    assert.equal(detail.application.signup.open, true);
    assert.equal(detail.application.signup.version, '1');
    assert.equal(detail.canChange, true);
    assert.equal(detail.accessLobbySignupOpen, true);
    await assert.rejects(signup.ownerDetail(stranger, open.id), appFails(404, 'application_not_found'));
    await assert.rejects(signup.ownerChange(stranger, open.id, { open: false, expectedVersion: '1' }), appFails(404, 'application_not_found'));

    // First entry while open records membership.
    assert.equal((await apps.entry(member, open.clientId)).admitted, true);
    assert.equal((await signup.ownerDetail(owner, open.id)).members, 1);

    // Owner closes; invalid and stale changes are refused.
    await assert.rejects(signup.ownerChange(owner, open.id, { open: 'no', expectedVersion: '1' }), appFails(400, 'invalid_signup_change'));
    await assert.rejects(signup.ownerChange(owner, open.id, { open: false, expectedVersion: '1', extra: 1 }), appFails(400, 'invalid_signup_change'));
    await assert.rejects(signup.ownerChange(owner, open.id, { open: false, expectedVersion: '1', reference: 'x' }), appFails(400, 'invalid_signup_change'));
    const closed = await signup.ownerChange(owner, open.id, { open: false, expectedVersion: '1' });
    assert.equal(closed.changed, true);
    assert.equal(closed.application.signup.open, false);
    assert.equal(closed.application.signup.changedAs, 'owner');
    assert.equal(closed.application.signup.version, '2');
    assert.equal((await signup.ownerChange(owner, open.id, { open: false, expectedVersion: '1' })).changed, false, 'same retry');
    await assert.rejects(signup.ownerChange(owner, open.id, { open: true, expectedVersion: '1' }), appFails(409, 'stale_signup_change'));
    const events = await pool.query("SELECT actor_person_id,action FROM application_events WHERE application_id=$1 AND action LIKE 'application.signup_%'", [open.id]);
    assert.deepEqual(events.rows, [{ actor_person_id: owner, action: 'application.signup_closed' }]);

    // Existing member enters; a newcomer is refused; the gateway refuses new accounts started from this app.
    assert.equal((await apps.entry(member, open.clientId)).admitted, true);
    await assert.rejects(apps.entry(newcomer, open.clientId), appFails(403, 'application_signup_closed'));
    assert.equal(await signup.admitsClient(open.clientId), false);
    assert.equal(await signup.admitsClient('unknown-client'), true, 'an unknown client leaves the AccessLobby switch to decide');
    const listed = (await apps.visible(newcomer)).find(app => app.id === open.id);
    assert.equal(listed?.admitted, false);
    assert.equal(listed && 'signupClosed' in listed && listed.signupClosed, true);
    const returning = (await apps.visible(member)).find(app => app.id === open.id);
    assert.equal(returning?.admitted, true);
    assert.equal(returning && 'membersOnly' in returning && returning.membersOnly, true);

    // A grant-required app: a current grant still admits a new person when closed.
    const restricted = await activeApp(apps, pool, owner, 'grant_required');
    await signup.ownerChange(owner, restricted.id, { open: false, expectedVersion: '1' });
    await assert.rejects(apps.entry(invited, restricted.clientId), appFails(403, 'application_entry_denied'));
    await apps.grant(owner, restricted.id, invited, undefined);
    assert.equal((await apps.entry(invited, restricted.clientId)).admitted, true);

    // A member whose grant ended is refused, and the app list says which way it ended.
    const ended = async () => {
      const listed = (await apps.visible(invited)).find(app => app.id === restricted.id)!;
      return { admitted: listed.admitted, grantEnded: 'grantEnded' in listed ? listed.grantEnded : undefined };
    };
    assert.deepEqual(await ended(), { admitted: true, grantEnded: undefined });
    await pool.query("UPDATE application_grants SET expires_at=clock_timestamp()-interval '1 minute' WHERE application_id=$1 AND person_id=$2", [restricted.id, invited]);
    assert.deepEqual(await ended(), { admitted: false, grantEnded: 'expired' });
    await assert.rejects(apps.entry(invited, restricted.clientId), appFails(403, 'application_entry_denied'));
    await apps.revoke(owner, restricted.id, invited);
    assert.deepEqual(await ended(), { admitted: false, grantEnded: 'revoked' });
    const never = (await apps.visible(newcomer)).find(app => app.id === restricted.id)!;
    assert.equal('grantEnded' in never, false);

    // Reopening lets the newcomer join.
    await signup.ownerChange(owner, open.id, { open: true, expectedVersion: '2' });
    assert.equal(await signup.admitsClient(open.clientId), true, 'the cache is dropped after a change');
    assert.equal((await apps.entry(newcomer, open.clientId)).admitted, true);

    // AccessLobby's own clients use the platform switch only.
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,activated_at,origin_verified_at)
      VALUES($1,'accesslobby-web','AccessLobby',$2,'https://al.example.test/callback','https://al.example.test/','discoverable','authenticated_open','c','active','first_party',now(),now())`,
    [randomUUID(), owner]);
    const core = (await pool.query<{ id: string }>("SELECT id FROM applications WHERE client_id='accesslobby-web'")).rows[0]!.id;
    await assert.rejects(signup.ownerChange(owner, core, { open: false, expectedVersion: '1' }), appFails(403, 'protected_application'));
  } finally { await close(); }
});

test('platform owners, admins and application operators change any app sign-up with step-up and audit', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const apps = new ApplicationStore(pool, ['accesslobby-web']);
  const operators = new OperatorStore(pool);
  const signup = new ApplicationSignupStore(pool, operators);
  const registration = new PlatformRegistrationStore(pool, operators);
  const [owner, platformOwner, admin, appOperator, identityOperator, reader] = await people(pool, 6) as
    [string, string, string, string, string, string];
  try {
    await manageOperatorRole(pool, platformOwner, 'grant', 'platform_owner', 'bootstrap-owner-001');
    await manageOperatorRole(pool, admin, 'grant', 'platform_admin', 'bootstrap-admin-001');
    await manageOperatorRole(pool, appOperator, 'grant', 'application_operator', 'bootstrap-appop-001');
    await manageOperatorRole(pool, identityOperator, 'grant', 'identity_operator', 'bootstrap-idop-001');
    await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'bootstrap-reader-001');
    const app = await activeApp(apps, pool, owner, 'authenticated_open');

    // Who may change it.
    for (const person of [platformOwner, admin, appOperator]) {
      assert.equal((await operators.access(person)).capabilities.manageRegistration, true);
      assert.equal((await signup.operatorDetail(person, app.id)).canChange, true);
    }
    for (const person of [identityOperator, reader]) {
      assert.equal((await operators.access(person)).capabilities.manageRegistration, false);
      assert.equal((await signup.operatorDetail(person, app.id)).canChange, false);
      await assert.rejects(signup.operatorChange(person, app.id, { open: false, expectedVersion: '1', reference: 'close-001' }),
        opFails(403, 'operator_access_denied'));
    }
    // Application operators also switch AccessLobby itself (owner's choice, ADR 033).
    assert.equal((await registration.change(appOperator, { enabled: false, reference: 'al-close-001', expectedVersion: '0' })).changed, true);
    await assert.rejects(registration.change(identityOperator, { enabled: true, reference: 'al-open-001', expectedVersion: '1' }),
      opFails(403, 'operator_access_denied'));

    // Step-up is required from the browser; a reference is required.
    await assert.rejects(signup.operatorChange(admin, app.id, { open: false, expectedVersion: '1', reference: 'close-001' },
      { client: 'accesslobby-web', acr: '1' } as unknown as AuthenticatedSubject), opFails(403, 'operator_step_up_required'));
    await assert.rejects(signup.operatorChange(admin, app.id, { open: false, expectedVersion: '1' }), opFails(400, 'invalid_signup_change'));

    const changed = await signup.operatorChange(appOperator, app.id, { open: false, expectedVersion: '1', reference: 'close-001' });
    assert.equal(changed.changed, true);
    assert.equal(changed.application.signup.changedAs, 'operator');
    assert.equal(changed.accessLobbySignupOpen, false);
    const audit = await pool.query('SELECT actor_person_id,action,target_type,target_id,reference FROM operator_audit_events WHERE target_id=$1', [app.id]);
    assert.deepEqual(audit.rows, [{ actor_person_id: appOperator, action: 'application.signup_closed', target_type: 'application',
      target_id: app.id, reference: 'close-001' }]);

    // The owner sees the operator's change and can reopen (their own app).
    assert.equal((await signup.ownerDetail(owner, app.id)).application.signup.open, false);
    await signup.ownerChange(owner, app.id, { open: true, expectedVersion: '2' });

    const list = await signup.operatorList(reader, undefined);
    assert.equal(list.accessLobbySignupOpen, false);
    assert.equal(list.applications.find(item => item.id === app.id)?.signup.open, true);
    await assert.rejects(signup.operatorList(owner, undefined), opFails(403, 'operator_access_denied'));
    await assert.rejects(signup.operatorList(reader, 'bad'), opFails(400, 'invalid_admin_cursor'));
  } finally { await close(); }
});

test('the migration keeps everyone who already used an app as a member, and can run again', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const apps = new ApplicationStore(pool, ['accesslobby-web']);
  const [owner, used, granted, never] = await people(pool, 4) as [string, string, string, string];
  try {
    const app = await activeApp(apps, pool, owner, 'grant_required');
    assert.equal((await pool.query('SELECT signup_open FROM applications WHERE id=$1', [app.id])).rows[0].signup_open, true, 'every app starts open');
    // Data written before this change: a recorded session and a grant, no member rows.
    await pool.query(`INSERT INTO peer_session_receipts(receipt_hash,client_id,person_id,issuer,sid,expires_at)
      VALUES($1,$2,$3,'https://iam.example.test','sid-1',now()+interval '1 hour')`, ['a'.repeat(64), app.clientId, used]);
    await pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)", [app.id, granted, owner]);
    const sql = readFileSync(fileURLToPath(new URL('../migrations/025_application_signup.sql', import.meta.url)), 'utf8');
    await pool.query(sql);
    await pool.query(sql);
    const members = (await pool.query<{ person_id: string }>('SELECT person_id FROM application_members WHERE application_id=$1', [app.id]))
      .rows.map(row => row.person_id).sort();
    assert.deepEqual(members, [used, granted].sort());
    assert.ok(!members.includes(never));
  } finally { await close(); }
});
