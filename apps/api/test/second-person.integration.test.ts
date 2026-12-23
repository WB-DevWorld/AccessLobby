import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import { AdminDeletionRequestsStore } from '../src/account-deletion.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore, type OperatorRole } from '../src/operators.js';
import { PlatformRoleStore } from '../src/platform-roles.js';
import { OperatorApprovalStore } from '../src/second-person.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const rejected = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const grant = (role: OperatorRole, extra = {}) => ({ operation: 'grant', role, reference: 'second-person-1', ...extra });
const revoke = (role: OperatorRole) => ({ operation: 'revoke', role, reference: 'second-person-2' });

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const operators = new OperatorStore(pool);
  const person = async (...roles: OperatorRole[]) => {
    const id = randomUUID();
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
    for (const role of roles) await manageOperatorRole(pool, id, 'grant', role, 'fixture-role');
    return id;
  };
  const holds = async (id: string, role: string) => (await pool.query('SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role=$2 AND revoked_at IS NULL', [id, role])).rowCount === 1;
  return { pool, close, person, holds, roles: new PlatformRoleStore(pool, operators), approvals: new OperatorApprovalStore(pool, operators),
    deletions: new AdminDeletionRequestsStore(pool, operators) };
}
const deletionFor = async (pool: Pool, person: string) => {
  const id = randomUUID();
  await pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [id, person]);
  return id;
};

test('with one operator nothing waits: a lone owner keeps every power', live, async () => {
  const f = await fixture();
  try {
    const owner = await f.person('platform_owner', 'identity_operator'), other = await f.person(), leaving = await f.person();
    // People with roles that cannot do the action do not switch the rule on.
    await f.person('support_reader'); await f.person('platform_admin');
    const preview = await f.roles.detail(owner, other, { operation: 'grant', role: 'platform_owner' });
    assert.deepEqual(preview.preview?.secondPerson, { required: false, waiting: null });
    assert.equal((await f.roles.change(owner, other, grant('platform_admin'))).effect, 'grant');
    assert.equal((await f.deletions.decide(owner, await deletionFor(f.pool, leaving), { decision: 'completed', reference: 'lone-deletion' })).changed, true);
    // The second owner is made by the first alone. Two owners can still remove each other, so neither can be stuck behind an absent one.
    assert.equal((await f.roles.change(owner, other, grant('platform_owner'))).changed, true);
    assert.equal((await f.roles.change(owner, other, revoke('platform_owner'))).changed, true);
    assert.equal((await f.pool.query('SELECT 1 FROM operator_action_requests')).rowCount, 0);
  } finally { await f.close(); }
});

test('with a second owner, a powerful role needs both, and only for exactly the same change', live, async () => {
  const f = await fixture();
  try {
    const first = await f.person('platform_owner'), second = await f.person('platform_owner'), admin = await f.person('platform_admin'), target = await f.person();
    const asked = await f.roles.change(first, target, grant('platform_admin'));
    assert.deepEqual([asked.effect, asked.changed], ['waiting', false]);
    assert.equal(await f.holds(target, 'platform_admin'), false);
    // Asking again does not count as a second person or make a second request.
    const again = await f.roles.change(first, target, grant('platform_admin'));
    assert.equal(again.effect, 'waiting'); assert.equal(again.waiting!.id, asked.waiting!.id);
    await assert.rejects(f.roles.change(admin, target, grant('platform_admin')), rejected(403, 'platform_owner_required'));
    await assert.rejects(f.roles.change(target, target, grant('platform_admin')), rejected(403, 'self_role_change_forbidden'));

    const seen = (await f.roles.detail(second, target, { operation: 'grant', role: 'platform_admin' })).preview!.secondPerson!;
    assert.deepEqual([seen.required, seen.waiting?.requestedBy, seen.waiting?.yours, seen.waiting?.same], [true, first, false, true]);
    // A different end date is a different change: it replaces the request and waits in turn.
    const lastDay = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const other = await f.roles.change(second, target, grant('platform_admin', { lastDay }));
    assert.equal(other.effect, 'waiting'); assert.notEqual(other.waiting!.id, asked.waiting!.id);
    assert.equal((await f.roles.change(first, target, grant('platform_admin', { lastDay }))).changed, true);
    assert.equal(await f.holds(target, 'platform_admin'), true);

    const history = (await f.pool.query("SELECT actor_person_id,action FROM operator_audit_events WHERE actor_person_id IS NOT NULL ORDER BY id")).rows
      .map(row => [row.actor_person_id === first ? 'first' : 'second', row.action.replace(/^operator\./, '').replace(/_\d{4}_\d\d_\d\d$/, '')]);
    assert.deepEqual(history, [['first', 'approval.requested'], ['second', 'approval.replaced'], ['second', 'approval.requested'], ['first', 'approval.approved'],
      ['first', 'role.platform_admin.granted'], ['first', 'role.platform_admin.ends_after']]);
    await assert.rejects(f.pool.query("UPDATE operator_action_requests SET closed_by=requested_by WHERE status='approved'"), { code: '23514' }, 'the database refuses self-approval');
  } finally { await f.close(); }
});

test('taking power away stays immediate, except for an owner while a third owner can agree', live, async () => {
  const f = await fixture();
  try {
    const [a, b, c] = [await f.person('platform_owner'), await f.person('platform_owner', 'identity_operator'), await f.person('platform_owner', 'platform_admin')];
    const helper = await f.person();
    for (const [person, role] of [[b, 'identity_operator'], [c, 'platform_admin']] as const) assert.equal((await f.roles.change(a, person, revoke(role))).changed, true);
    assert.equal((await f.roles.change(a, helper, grant('support_reader'))).changed, true, 'ordinary roles need one person');
    assert.equal((await f.roles.change(a, b, revoke('platform_owner'))).effect, 'waiting');
    assert.equal(await f.holds(b, 'platform_owner'), true);
    assert.equal((await f.roles.change(c, b, revoke('platform_owner'))).changed, true);
  } finally { await f.close(); }
});

test('giving a powerful role for longer needs a second person; ending it sooner does not', live, async () => {
  const f = await fixture();
  try {
    const a = await f.person('platform_owner'), b = await f.person('platform_owner'), target = await f.person();
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    await manageOperatorRole(f.pool, target, 'grant', 'identity_operator', 'fixture-role', day(10));
    assert.equal((await f.roles.change(a, target, grant('identity_operator', { lastDay: day(4) }))).effect, 'change_end');
    assert.equal((await f.roles.change(a, target, grant('identity_operator', { lastDay: day(8) }))).effect, 'waiting');
    assert.equal((await f.roles.change(a, target, grant('identity_operator'))).effect, 'waiting');
    assert.equal((await f.roles.change(b, target, grant('identity_operator'))).effect, 'change_end');
  } finally { await f.close(); }
});

test('a request lapses with time, with its author’s role, and when something changed meanwhile', live, async () => {
  const f = await fixture();
  try {
    const a = await f.person('platform_owner'), b = await f.person('platform_owner'), c = await f.person('platform_owner'), target = await f.person();
    await f.roles.change(a, target, grant('platform_admin'));
    await f.pool.query("UPDATE operator_action_requests SET expires_at=clock_timestamp()");
    assert.equal((await f.roles.change(b, target, grant('platform_admin'))).effect, 'waiting', 'an expired request approves nothing');
    await manageOperatorRole(f.pool, b, 'revoke', 'platform_owner', 'fixture-revoke');
    assert.equal((await f.roles.change(c, target, grant('platform_admin'))).effect, 'waiting', 'its author is no longer an owner');
    await manageOperatorRole(f.pool, target, 'grant', 'support_reader', 'fixture-meanwhile');
    assert.equal((await f.roles.change(a, target, grant('platform_admin'))).effect, 'waiting', 'the person changed since it was asked');
    assert.equal(await f.holds(target, 'platform_admin'), false);
    // The other owner is gone: the rule switches off instead of locking the last one out.
    await manageOperatorRole(f.pool, c, 'revoke', 'platform_owner', 'fixture-revoke');
    assert.equal((await f.roles.change(a, target, grant('platform_admin'))).changed, true);
    assert.deepEqual((await f.pool.query('SELECT status FROM operator_action_requests ORDER BY requested_at')).rows.map(row => row.status), ['expired', 'replaced', 'replaced', 'not_needed']);
  } finally { await f.close(); }
});

test('two owners asking at the same moment complete it once', live, async () => {
  const f = await fixture();
  try {
    const a = await f.person('platform_owner'), b = await f.person('platform_owner'), target = await f.person();
    const results = await Promise.all([a, b].map(owner => f.roles.change(owner, target, grant('platform_admin'))));
    assert.deepEqual(results.map(item => item.effect).sort(), ['grant', 'waiting']);
    assert.equal((await f.pool.query("SELECT 1 FROM operator_audit_events WHERE action='operator.role.platform_admin.granted' AND target_id=$1", [target])).rowCount, 1);
  } finally { await f.close(); }
});

test('completing an account deletion takes two identity operators; declining takes one', live, async () => {
  const f = await fixture();
  try {
    const a = await f.person('identity_operator'), b = await f.person('identity_operator'), leaving = await f.person(), staying = await f.person();
    const id = await deletionFor(f.pool, leaving), completed = { decision: 'completed', reference: 'deletion-pair' };
    const asked = await f.deletions.decide(a, id, completed);
    assert.equal(asked.changed, false); assert.equal(asked.request.status, 'requested'); assert.ok(asked.waiting);
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [leaving])).rows[0].status, 'active');
    const row = (await f.deletions.list(b, {})).requests[0]!;
    assert.deepEqual([row.secondPerson?.required, row.secondPerson?.waiting?.requestedBy], [true, a]);
    const done = await f.deletions.decide(b, id, completed);
    assert.equal(done.changed, true); assert.equal(done.request.status, 'completed');
    assert.equal((await f.deletions.decide(b, id, completed)).changed, false, 'a repeat changes nothing');
    assert.equal((await f.deletions.decide(a, await deletionFor(f.pool, staying), { decision: 'declined', reference: 'deletion-no' })).changed, true);
    // Declining skips the second person because it also skips everything the second person guards.
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [staying])).rows[0].status, 'active');
    assert.equal((await f.pool.query("SELECT status FROM account_deletion_requests WHERE person_id=$1", [staying])).rows[0].status, 'declined');
  } finally { await f.close(); }
});

test('operators read the queue; the author withdraws and someone who could approve declines', live, async () => {
  const f = await fixture();
  try {
    const a = await f.person('platform_owner', 'identity_operator'), b = await f.person('platform_owner', 'identity_operator');
    const admin = await f.person('platform_admin'), reader = await f.person('support_reader'), outsider = await f.person();
    const target = await f.person(), leaving = await f.person();
    await f.roles.change(a, target, grant('platform_owner'));
    const deletion = await deletionFor(f.pool, leaving);
    await f.deletions.decide(a, deletion, { decision: 'completed', reference: 'queue-deletion' });
    const list = async (id: string) => (await f.approvals.list(id)).requests.map(item => [item.kind, item.yours, item.canClose]);
    assert.deepEqual(await list(a), [['role_change', true, true], ['account_deletion', true, true]]);
    assert.deepEqual(await list(b), [['role_change', false, true], ['account_deletion', false, true]]);
    for (const id of [admin, reader]) assert.deepEqual(await list(id), [['role_change', false, false], ['account_deletion', false, false]]);
    await assert.rejects(f.approvals.list(outsider), rejected(403, 'operator_access_denied'));
    const [role] = (await f.approvals.list(b)).requests, body = { reference: 'queue-close' };
    assert.deepEqual(role!.details, { personId: target, operation: 'grant', role: 'platform_owner', lastDay: null });
    for (const id of [admin, reader, outsider]) await assert.rejects(f.approvals.close(id, role!.id, body), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.approvals.close(b, role!.id, {}), rejected(400, 'invalid_approval_change'));
    await assert.rejects(f.approvals.close(b, randomUUID(), body), rejected(404, 'approval_not_found'));
    assert.equal((await f.approvals.close(b, role!.id, body)).status, 'declined');
    await assert.rejects(f.approvals.close(a, role!.id, body), rejected(409, 'approval_closed'));
    // A deletion the person cancelled leaves the queue by itself.
    await f.pool.query("UPDATE account_deletion_requests SET status='cancelled',closed_at=now() WHERE id=$1", [deletion]);
    assert.deepEqual(await list(b), []);
    const asked = await f.roles.change(b, target, grant('platform_admin'));
    assert.equal((await f.approvals.close(b, asked.waiting!.id, body)).status, 'withdrawn');
  } finally { await f.close(); }
});
