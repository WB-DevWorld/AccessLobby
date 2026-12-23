import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorAccessDirectoryStore } from '../src/operator-access-directory.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { PersonControlStore } from '../src/person-controls.js';
import { longestRoleDays, PlatformRoleStore, roleEnd } from '../src/platform-roles.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const rejected = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const end = (lastDay: string) => new Date(Date.parse(`${lastDay}T00:00:00Z`) + 86_400_000).toISOString();
const grant = (role: string, lastDay?: string | null) => ({ operation: 'grant', role, reference: 'role-end-001', ...(lastDay === undefined ? {} : { lastDay }) });

async function browser(pool: Pool, person: string): Promise<AuthenticatedSubject> {
  const now = Math.floor(Date.now() / 1000);
  const auth = { issuer: 'https://roles.example.test', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), acr: '2',
    issuedAt: now, authTime: now, expiresAt: now + 300 };
  await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, person]);
  return auth as unknown as AuthenticatedSubject;
}
async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const [owner, admin, target] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [owner, admin, target]) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await manageOperatorRole(pool, owner, 'grant', 'platform_owner', 'bootstrap-owner');
  await manageOperatorRole(pool, admin, 'grant', 'platform_admin', 'bootstrap-admin');
  const operators = new OperatorStore(pool);
  return { pool, close, owner, admin, target, operators, roles: new PlatformRoleStore(pool, operators) };
}
/** Time passing: only the stored end moves. */
const expire = (pool: Pool, person: string, role: string) =>
  pool.query("UPDATE platform_operator_roles SET expires_at=clock_timestamp()-interval '1 second' WHERE person_id=$1 AND role=$2", [person, role]);

test('a last day is a real UTC date, today up to a year ahead, never on the owner role or a revocation', () => {
  const now = Date.parse('2026-12-22T18:00:00Z');
  assert.equal(roleEnd('grant', 'support_reader', '2026-12-22', now)?.toISOString(), '2026-12-23T00:00:00.000Z');
  assert.equal(roleEnd('grant', 'support_reader', null, now), null);
  assert.ok(roleEnd('grant', 'support_reader', new Date(now + longestRoleDays * 86_400_000).toISOString().slice(0, 10), now));
  for (const value of ['2026-12-21', '2027-02-30', '2028-01-01', '22/12/2026', '2026-12-23T00:00:00Z', 20261223, {}]) {
    assert.throws(() => roleEnd('grant', 'support_reader', value, now), rejected(400, 'invalid_role_end'));
  }
  assert.throws(() => roleEnd('revoke', 'support_reader', '2026-12-23', now), rejected(400, 'invalid_role_end'));
  assert.throws(() => roleEnd('grant', 'platform_owner', '2026-12-23', now), rejected(409, 'owner_role_cannot_end'));
});

test('every query that decides or shows current operator authority honours the end date', () => {
  const directory = new URL('../src/', import.meta.url);
  const offenders: string[] = [];
  for (const file of readdirSync(directory).filter(name => name.endsWith('.ts') && name !== 'operator-role-status.ts')) {
    const source = readFileSync(new URL(file, directory), 'utf8');
    // Whole statements: any SQL literal that names the table, or an alias joined to it.
    for (const literal of source.match(/`[^`]*platform_operator_roles[^`]*`|'[^'\n]*platform_operator_roles[^'\n]*'/g) ?? []) {
      const aliases = [...literal.matchAll(/platform_operator_roles\s+(?:AS\s+)?([a-z_]+)\b/gi)].map(match => match[1]!)
        .filter(alias => !/^(where|on|set|drop|add|join|order)$/i.test(alias));
      // Without an alias, only this table's own clause counts: other tables also have a revoked_at.
      const own = literal.split('platform_operator_roles').slice(1).map(part => part.split(/\bFROM\b/)[0]!);
      if (own.some(part => /(?<![\w.])revoked_at IS NULL/.test(part)) || aliases.some(alias => new RegExp(`\\b${alias}\\.revoked_at IS NULL(?! AND NOT)`).test(literal))) offenders.push(file);
    }
  }
  assert.deepEqual(offenders, [], 'use currentOperatorRole() from operator-role-status.ts');
});

test('a role ends by itself everywhere, and no existing or owner role ever does', live, async () => {
  const f = await fixture();
  try {
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM platform_operator_roles WHERE expires_at IS NOT NULL')).rows[0].n, 0);
    await assert.rejects(f.roles.change(f.owner, f.target, grant('platform_owner', day(3))), rejected(409, 'owner_role_cannot_end'));
    await assert.rejects(manageOperatorRole(f.pool, f.target, 'grant', 'platform_owner', 'cli-owner-end', day(3)), rejected(409, 'owner_role_cannot_end'));
    await assert.rejects(expire(f.pool, f.owner, 'platform_owner'), { code: '23514' }, 'the database refuses it too');

    // One role manager only, so ROL-002's second person is not asked for here.
    await manageOperatorRole(f.pool, f.admin, 'revoke', 'platform_admin', 'single-manager');
    const auth = await browser(f.pool, f.target), directory = new OperatorAccessDirectoryStore(f.pool), people = new PersonControlStore(f.pool, f.operators);
    assert.equal((await f.roles.change(f.owner, f.target, grant('identity_operator', day(2)))).changed, true);
    assert.equal((await f.operators.access(f.target, auth)).capabilities.managePeople, true);
    assert.equal((await directory.list(f.target, auth, { q: f.target })).operators[0]!.grants[0]!.expiresAt?.replace(/\+00:00$/, '.000Z'), end(day(2)));
    assert.equal((await people.detail(f.owner, f.target)).person.protectedOperator, true);

    await expire(f.pool, f.target, 'identity_operator');
    await assert.rejects(f.operators.access(f.target, auth), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.operators.require(f.target, 'people'), rejected(403, 'operator_access_denied'));
    await assert.rejects(directory.list(f.target, auth), rejected(403, 'operator_access_denied'));
    await assert.rejects(people.change(f.target, f.admin, { status: 'suspended', reference: 'late-change', expectedVersion: '0' }), rejected(403, 'operator_access_denied'));
    assert.equal((await people.detail(f.owner, f.target)).person.protectedOperator, false);

    const ownerAuth = await browser(f.pool, f.owner);
    assert.equal((await directory.list(f.owner, ownerAuth, { q: f.target })).operators.length, 0, 'not an active grant');
    const ended = (await directory.list(f.owner, ownerAuth, { q: f.target, state: 'ended' })).operators[0]!.grants[0]!;
    assert.deepEqual([ended.ended, ended.effective, ended.revokedAt], [true, false, null]);

    // Revoking an ended role changes nothing; granting it again is a new grant.
    assert.equal((await f.roles.change(f.owner, f.target, { operation: 'revoke', role: 'identity_operator', reference: 'role-end-002' })).changed, false);
    assert.equal((await f.roles.change(f.owner, f.target, grant('identity_operator'))).changed, true);
    const row = (await f.pool.query('SELECT grant_version,expires_at FROM platform_operator_roles WHERE person_id=$1', [f.target])).rows[0];
    assert.deepEqual([row.grant_version, row.expires_at], ['2', null]);
  } finally { await f.close(); }
});

test('an end date can be moved or removed without starting a new grant, and history names each last day', live, async () => {
  const f = await fixture();
  try {
    const last = day(5), later = day(9);
    for (const value of [last, last, later, null]) await f.roles.change(f.admin, f.target, grant('application_reviewer', value));
    const row = (await f.pool.query('SELECT grant_version,expires_at FROM platform_operator_roles WHERE person_id=$1', [f.target])).rows[0];
    assert.deepEqual([row.grant_version, row.expires_at], ['1', null], 'approvals given under this grant stay valid');
    const events = (await f.pool.query("SELECT action FROM operator_audit_events WHERE target_id=$1 ORDER BY id", [f.target])).rows.map(item => item.action.replace('operator.role.application_reviewer.', ''));
    assert.deepEqual(events, ['granted', `ends_after_${last.replaceAll('-', '_')}`, `ends_after_${later.replaceAll('-', '_')}`, 'end_removed']);
  } finally { await f.close(); }
});

test('a console grant needs the preview it confirms, and a stale preview is refused', live, async () => {
  const f = await fixture();
  try {
    const auth = await browser(f.pool, f.owner), wanted = { operation: 'grant', role: 'application_operator', lastDay: day(7) };
    const seen = await f.roles.detail(f.owner, f.target, wanted, auth);
    assert.deepEqual([seen.preview?.effect, seen.preview?.refusal, seen.preview?.otherHolders, seen.preview?.expiresAt], ['grant', null, 0, end(day(7))]);
    assert.deepEqual(seen.roles, []);
    assert.equal((await f.pool.query('SELECT 1 FROM platform_operator_roles WHERE person_id=$1', [f.target])).rowCount, 0, 'a preview writes nothing');

    const body = { ...wanted, reference: 'preview-001' };
    await assert.rejects(f.roles.change(f.owner, f.target, body, auth), rejected(400, 'role_preview_required'));
    await assert.rejects(f.roles.change(f.owner, f.target, { ...body, lastDay: day(8), expectedState: seen.preview!.state }, auth), rejected(409, 'stale_role_change'));
    assert.equal((await f.roles.change(f.owner, f.target, { ...body, expectedState: seen.preview!.state }, auth)).changed, true);
    // The same page submitted twice, or after someone else's change, is refused.
    await assert.rejects(f.roles.change(f.owner, f.target, { ...body, expectedState: seen.preview!.state }, auth), rejected(409, 'stale_role_change'));

    const again = await f.roles.detail(f.owner, f.target, { ...wanted, lastDay: '' }, auth);
    assert.equal(again.preview?.effect, 'change_end');
    assert.equal(again.roles[0]!.expiresAt, end(day(7)));
    assert.equal((await f.roles.detail(f.owner, f.target, wanted, auth)).preview?.effect, 'none');
    assert.equal((await f.roles.detail(f.owner, f.target, { operation: 'revoke', role: 'support_reader' }, auth)).preview?.effect, 'none');
    // Taking a role away works without a preview.
    assert.equal((await f.roles.change(f.owner, f.target, { operation: 'revoke', role: 'application_operator', reference: 'preview-002' }, auth)).changed, true);
  } finally { await f.close(); }
});

test('a preview says why a change would be refused, and only role managers can read one', live, async () => {
  const f = await fixture();
  try {
    const refusal = async (actor: string, target: string, role: string, operation = 'grant') => (await f.roles.detail(actor, target, { operation, role })).preview?.refusal;
    assert.equal(await refusal(f.owner, f.owner, 'platform_owner', 'revoke'), 'self_role_change_forbidden');
    assert.equal(await refusal(f.admin, f.target, 'platform_admin'), 'platform_owner_required');
    assert.equal(await refusal(f.admin, f.owner, 'support_reader'), 'platform_owner_required');
    assert.equal((await f.roles.detail(f.owner, f.owner, {})).self, true);
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.target]);
    assert.equal(await refusal(f.owner, f.target, 'support_reader'), 'active_operator_person_required');
    await assert.rejects(f.roles.detail(f.target, f.owner, {}), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.roles.detail(f.owner, randomUUID(), {}), rejected(404, 'person_not_found'));
    for (const query of [{ operation: 'grant' }, { role: 'support_reader' }, { operation: 'grant', role: 'x' }, { operation: 'grant', role: ['support_reader'] }, { extra: '1' }]) {
      await assert.rejects(f.roles.detail(f.owner, f.target, query), rejected(400, 'invalid_role_change'));
    }
  } finally { await f.close(); }
});
