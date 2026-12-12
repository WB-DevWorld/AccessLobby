import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { applyMigrations, loadMigrationManifest } from '../src/migration-runner.js';
import { OperatorError, operatorRoles, OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { PlatformRoleStore } from '../src/platform-roles.js';
import { PlatformRegistrationStore } from '../src/platform-registration.js';
import { applyRegistration, RegistrationApplyError } from '../src/apply-registration.js';
import type { AuthenticatedSubject } from '../src/auth.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const rejected = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;
const change = (operation: string, role: string, reference = `ref-${randomUUID()}`) => ({ operation, role, reference });

async function people(pool: import('pg').Pool, count: number) {
  const ids = Array.from({ length: count }, () => randomUUID());
  for (const id of ids) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  return ids;
}

test('governance roles manage grants with owner-only escalation, no self-change and a protected last owner', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const roles = new PlatformRoleStore(pool);
  const operators = new OperatorStore(pool);
  const [owner, admin, reviewer, newcomer, reader] = await people(pool, 5) as [string, string, string, string, string];
  try {
    // Bootstrap is the protected CLI only.
    await manageOperatorRole(pool, owner, 'grant', 'platform_owner', 'bootstrap-owner-001');
    await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'bootstrap-reader-001');
    const ownerAccess = await operators.access(owner);
    assert.deepEqual(ownerAccess.roles, ['platform_owner']);
    assert.equal(ownerAccess.capabilities.manageRoles, true);
    assert.equal(ownerAccess.capabilities.manageGovernanceRoles, true);
    assert.equal(ownerAccess.capabilities.managePeople, false, 'governance roles imply no people powers');
    assert.equal(ownerAccess.capabilities.reviewApplications, false);
    await assert.rejects(operators.require(owner, 'people'), rejected(403, 'operator_access_denied'));

    // Ordinary people, readers and capability holders cannot manage roles.
    await assert.rejects(roles.change(newcomer, reviewer, change('grant', 'support_reader')), rejected(403, 'operator_access_denied'));
    await assert.rejects(roles.change(reader, newcomer, change('grant', 'support_reader')), rejected(403, 'operator_access_denied'));

    assert.equal((await roles.change(owner, admin, change('grant', 'platform_admin'))).changed, true);
    assert.equal((await roles.change(owner, admin, change('grant', 'platform_admin'))).changed, false, 'idempotent');
    // An administrator manages capability roles for ordinary people only.
    assert.equal((await roles.change(admin, reviewer, change('grant', 'application_reviewer'))).changed, true);
    await assert.rejects(roles.change(admin, newcomer, change('grant', 'platform_admin')), rejected(403, 'platform_owner_required'));
    await assert.rejects(roles.change(admin, newcomer, change('grant', 'platform_owner')), rejected(403, 'platform_owner_required'));
    await assert.rejects(roles.change(admin, owner, change('grant', 'identity_operator')), rejected(403, 'platform_owner_required'));
    // No self-escalation or self-removal through the console.
    await assert.rejects(roles.change(admin, admin, change('grant', 'identity_operator')), rejected(403, 'self_role_change_forbidden'));
    await assert.rejects(roles.change(owner, owner, change('revoke', 'platform_owner')), rejected(403, 'self_role_change_forbidden'));
    // Invalid input and unknown targets.
    await assert.rejects(roles.change(owner, newcomer, { ...change('grant', 'superuser') }), rejected(400, 'invalid_role_change'));
    await assert.rejects(roles.change(owner, newcomer, { ...change('grant', 'support_reader'), extra: 1 }), rejected(400, 'invalid_role_change'));
    await assert.rejects(roles.change(owner, randomUUID(), change('grant', 'support_reader')), rejected(404, 'person_not_found'));
    await pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [newcomer]);
    await assert.rejects(roles.change(owner, newcomer, change('grant', 'support_reader')), rejected(409, 'active_operator_person_required'));

    // A second owner can be added; the last owner can never be removed.
    assert.equal((await roles.change(owner, admin, change('grant', 'platform_owner'))).changed, true);
    assert.equal((await roles.change(admin, owner, change('revoke', 'platform_owner'))).changed, true);
    await assert.rejects(manageOperatorRole(pool, admin, 'revoke', 'platform_owner', 'cli-last-owner'), rejected(409, 'last_platform_owner'));
    await assert.rejects(roles.change(owner, admin, change('revoke', 'platform_owner')), rejected(403, 'operator_access_denied'));
    // A suspended owner does not count as a remaining owner.
    await manageOperatorRole(pool, owner, 'grant', 'platform_owner', 'cli-restore-owner');
    await pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [owner]);
    await assert.rejects(manageOperatorRole(pool, admin, 'revoke', 'platform_owner', 'cli-last-active-owner'), rejected(409, 'last_platform_owner'));

    // Browser callers need native step-up assurance for every role change.
    const weak = { client: 'accesslobby-web', acr: '1' } as unknown as AuthenticatedSubject;
    await assert.rejects(roles.change(admin, reviewer, change('revoke', 'application_reviewer'), weak), rejected(403, 'operator_step_up_required'));

    const audit = await pool.query("SELECT actor_person_id,action,target_id FROM operator_audit_events WHERE action LIKE 'operator.role.%' ORDER BY id");
    assert.deepEqual(audit.rows.map(row => [row.actor_person_id, row.action]), [
      [null, 'operator.role.platform_owner.granted'], [null, 'operator.role.support_reader.granted'],
      [owner, 'operator.role.platform_admin.granted'], [admin, 'operator.role.application_reviewer.granted'],
      [owner, 'operator.role.platform_owner.granted'], [admin, 'operator.role.platform_owner.revoked'],
      [null, 'operator.role.platform_owner.granted']]);
  } finally { await close(); }
});

test('the sign-up setting is recorded by governance roles with versions and audit, then applied privately with readback', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const operators = new OperatorStore(pool);
  const registration = new PlatformRegistrationStore(pool, operators);
  const [admin, reader] = await people(pool, 2) as [string, string];
  try {
    await manageOperatorRole(pool, admin, 'grant', 'platform_admin', 'bootstrap-admin-001');
    await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'bootstrap-reader-002');
    assert.deepEqual((await registration.detail(reader)).registration.recorded, false);
    await assert.rejects(registration.change(reader, { enabled: true, reference: 'open-001', expectedVersion: '0' }),
      rejected(403, 'operator_access_denied'));
    await assert.rejects(registration.change(admin, { enabled: 'yes', reference: 'open-001', expectedVersion: '0' }),
      rejected(400, 'invalid_registration_change'));
    await assert.rejects(registration.change(admin, { enabled: true, reference: 'open-001', expectedVersion: '0' },
      { client: 'accesslobby-web', acr: '1' } as unknown as AuthenticatedSubject), rejected(403, 'operator_step_up_required'));

    assert.equal(await registration.admits(), true, 'no saved choice leaves the decision to the deployment');
    const opened = await registration.change(admin, { enabled: true, reference: 'open-001', expectedVersion: '0' });
    assert.equal(opened.changed, true);
    assert.equal(opened.registration.version, '1');
    assert.equal(opened.registration.applied, null);
    // Identical retry is idempotent; a stale page is refused.
    assert.equal((await registration.change(admin, { enabled: true, reference: 'open-001', expectedVersion: '0' })).changed, false);
    await assert.rejects(registration.change(admin, { enabled: false, reference: 'close-001', expectedVersion: '0' }),
      rejected(409, 'stale_registration_change'));

    // Private apply: refuses to open sign-up while the realm does not verify email.
    let realm = { registrationAllowed: false, verifyEmail: false, smtpServer: { host: 'not-sent' } };
    const writes: unknown[] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') { writes.push(JSON.parse(String(init.body))); realm = { ...realm, ...JSON.parse(String(init.body)) }; return new Response(null, { status: 204 }); }
      return new Response(JSON.stringify(realm), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const options = { token: 'x'.repeat(30), base: 'http://localhost:8080', fetcher, deployDefault: 'false' };
    const checked = await applyRegistration(pool, 'check', options);
    assert.equal(checked.state, 'drift');
    assert.equal(checked.deployDefaultMatches, false);
    await assert.rejects(applyRegistration(pool, 'apply', options),
      (error: unknown) => error instanceof RegistrationApplyError && error.code === 'registration_requires_verified_email');
    assert.equal(writes.length, 0);
    realm.verifyEmail = true;
    const applied = await applyRegistration(pool, 'apply', options);
    assert.equal(applied.state, 'applied');
    assert.deepEqual(writes, [{ registrationAllowed: true }], 'only the one field is written');
    const detail = (await registration.detail(admin)).registration;
    assert.equal(detail.applied?.current, true);
    assert.equal(detail.applied?.enabled, true);
    // Re-applying after a deployment reset is idempotent and writes no new history.
    realm.registrationAllowed = false;
    assert.equal((await applyRegistration(pool, 'apply', options)).recordedApplication, false);
    assert.equal(realm.registrationAllowed, true);

    assert.equal(await registration.admits(), true);
    const closed = await registration.change(admin, { enabled: false, reference: 'close-001', expectedVersion: '1' });
    assert.equal(await registration.admits(), false, 'closing takes effect without the protected apply step');
    const unavailable = new PlatformRegistrationStore({ query: async () => { throw new Error('down'); } } as never, operators);
    await assert.rejects(unavailable.admits(), /down/, 'a failed read never admits');
    assert.equal(closed.registration.applied?.current, false, 'saved but not yet applied');
    await applyRegistration(pool, 'apply', options);
    assert.equal(realm.registrationAllowed, false);

    const audit = await pool.query(`SELECT actor_person_id,action,target_type,target_id,reference FROM operator_audit_events
      WHERE target_type='platform_setting' ORDER BY id`);
    assert.deepEqual(audit.rows.map(row => [row.actor_person_id, row.action, row.reference]), [
      [admin, 'operator.registration.opened', 'open-001'], [null, 'operator.registration.applied', 'open-001'],
      [admin, 'operator.registration.closed', 'close-001'], [null, 'operator.registration.applied', 'close-001']]);
  } finally { await close(); }
});

test('every deployment replays all migrations, also after each operator role has been granted', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const [person] = await people(pool, 1) as [string];
    for (const role of operatorRoles) await manageOperatorRole(pool, person, 'grant', role, 'replay-001');
    // A revoked grant keeps its row, so it must survive a replay too.
    await manageOperatorRole(pool, person, 'revoke', 'support_reader', 'replay-002');
    const before = (await pool.query('SELECT * FROM platform_operator_roles ORDER BY role')).rows;
    await applyMigrations(pool, loadMigrationManifest());
    assert.deepEqual((await pool.query('SELECT * FROM platform_operator_roles ORDER BY role')).rows, before);
    await assert.rejects(pool.query('UPDATE platform_operator_roles SET role=$1', ['unknown_role']), { code: '23514' });
  } finally { await close(); }
});
