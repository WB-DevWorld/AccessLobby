import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { parseAdminDirectoryQuery } from '../src/admin-directory-query.js';
import { ApplicationReviewStore } from '../src/application-reviews.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { openIsolatedDatabase } from './isolated-database.js';

const invalid = (code: string) => (error: unknown) => error instanceof OperatorError && error.status === 400 && error.code === code;
const denied = (error: unknown) => error instanceof OperatorError && error.status === 403 && error.code === 'operator_access_denied';

test('directory HTTP query shape rejects repeated, structured, unknown and invalid status input', () => {
  for (const kind of ['people', 'organizations', 'applications'] as const) {
    assert.deepEqual(parseAdminDirectoryQuery({}, kind), { q: undefined, after: undefined, status: undefined });
    assert.deepEqual(parseAdminDirectoryQuery({ q: 'literal%_', status: '' }, kind), { q: 'literal%_', after: undefined, status: '' });
    for (const value of [null, [], 'status=active', { unknown: 'x' }, { limit: '9999' }, { 'status[]': 'active' },
      { q: ['a', 'b'] }, { after: ['a'] }, { status: ['active', 'active'] }, { status: { eq: 'active' } }, { q: null }]) {
      assert.throws(() => parseAdminDirectoryQuery(value, kind), invalid('invalid_admin_query'));
    }
    for (const status of ['ACTIVE', ' active', 'active ', 'all', 'active,suspended', "active' OR true --", '\u0000']) {
      assert.throws(() => parseAdminDirectoryQuery({ status }, kind), invalid('invalid_admin_status'));
    }
  }
  for (const kind of ['people', 'organizations'] as const) {
    for (const status of ['requested', 'cancelled']) assert.throws(() => parseAdminDirectoryQuery({ status }, kind), invalid('invalid_admin_status'));
  }
});

test('real PostgreSQL people and organization status filters compose with literal search and UUID keyset paging', async () => {
  const { pool, close } = await openIsolatedDatabase();
  const actor = randomUUID(), ordinary = randomUUID();
  const operators = new OperatorStore(pool);
  const personIds = Array.from({ length: 60 }, (_, i) => `11110000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const orgIds = Array.from({ length: 60 }, (_, i) => `22220000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  try {
    for (const id of [actor, ordinary]) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
    await manageOperatorRole(pool, actor, 'grant', 'support_reader', 'status-filter-reader');
    for (let i = 0; i < 60; i++) {
      const status = i % 2 === 0 ? 'active' : 'suspended';
      await pool.query('INSERT INTO persons(id,status) VALUES($1,$2)', [personIds[i], status]);
      await pool.query('INSERT INTO organizations(id,name,status,created_by) VALUES($1,$2,$3,$4)',
        [orgIds[i], `Status directory ${i < 2 ? '%_\\literal' : `team ${i}`}`, status, ordinary]);
    }
    for (const status of ['active', 'suspended']) {
      const expectedPeople = personIds.filter((_, i) => (i % 2 === 0) === (status === 'active'));
      const first = await operators.people(actor, '1111', undefined, status);
      const next = await operators.people(actor, '1111', first.nextCursor, status);
      assert.equal(first.people.length, 25);
      assert.equal(next.people.length, 5);
      assert.deepEqual([...first.people, ...next.people].map(row => row.id), expectedPeople);
      assert.ok([...first.people, ...next.people].every(row => row.status === status));
      assert.equal(next.nextCursor, null);
      const expectedOrgs = orgIds.filter((_, i) => (i % 2 === 0) === (status === 'active'));
      const orgFirst = await operators.organizations(actor, 'sTaTuS dIrEcToRy', undefined, status);
      const orgNext = await operators.organizations(actor, 'status directory', orgFirst.nextCursor, status);
      assert.equal(orgFirst.organizations.length, 25);
      assert.deepEqual([...orgFirst.organizations, ...orgNext.organizations].map(row => row.id), expectedOrgs);
      assert.equal(orgNext.nextCursor, null);
      assert.deepEqual((await operators.organizations(actor, '%_\\', undefined, status)).organizations.map(row => row.id),
        [orgIds[status === 'active' ? 0 : 1]]);
      assert.equal((await operators.organizations(actor, "' OR 1=1 --", undefined, status)).organizations.length, 0);
    }
    assert.deepEqual(await operators.people(actor, '1111'), await operators.people(actor, '1111', undefined, ''));
    assert.deepEqual(await operators.organizations(actor, 'status directory'), await operators.organizations(actor, 'status directory', undefined, ''));
    assert.equal((await operators.people(actor, personIds[0], undefined, 'suspended')).people.length, 0);
    assert.equal((await operators.organizations(actor, orgIds[0], undefined, 'suspended')).organizations.length, 0);
    for (const status of [null, [], ['active'], {}, 'active,suspended', 'all', 'requested', "' OR true --"]) {
      await assert.rejects(operators.people(actor, undefined, undefined, status), invalid('invalid_admin_status'));
      await assert.rejects(operators.organizations(actor, undefined, undefined, status), invalid('invalid_admin_status'));
    }
    await assert.rejects(operators.people(ordinary, '1111', undefined, 'active'), denied);
    await manageOperatorRole(pool, actor, 'revoke', 'support_reader', 'status-filter-revoked');
    await assert.rejects(operators.people(actor, '1111', undefined, 'active'), denied);
    await assert.rejects(operators.organizations(actor, '', undefined, 'suspended'), denied);
  } finally { await close(); }
});

test('real PostgreSQL application status filters preserve literal search, all four statuses and bounded pagination', async () => {
  const { pool, close } = await openIsolatedDatabase();
  const actor = randomUUID(), owner = randomUUID();
  const operators = new OperatorStore(pool), reviews = new ApplicationReviewStore(pool, operators);
  const statuses = ['requested', 'active', 'suspended', 'cancelled'] as const;
  try {
    for (const id of [actor, owner]) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
    await manageOperatorRole(pool, actor, 'grant', 'support_reader', 'application-status-reader');
    const byStatus = new Map<string, string[]>();
    for (let s = 0; s < statuses.length; s++) {
      const ids: string[] = [];
      for (let i = 0; i < 28; i++) {
        const id = `3333000${s}-0000-4000-8000-${String(i).padStart(12, '0')}`;
        ids.push(id);
        await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,status,trust_class,activated_at,
          redirect_uri,logout_uri,visibility,admission,origin_challenge,origin_verified_at,origin_verified_host)
          VALUES($1,$2,$3,$4,$5,$6,$7,'https://filter.invalid/callback','https://filter.invalid/',
            'hidden','grant_required','private-proof',now(),'_accesslobby-verify.filter.invalid')`,
        [id, `filter-${s}-${i}`, `Filter app ${i === 0 ? '%_\\literal' : i}`, owner, statuses[s],
          statuses[s] === 'active' ? 'first_party' : 'unreviewed', statuses[s] === 'active' ? new Date() : null]);
      }
      byStatus.set(statuses[s]!, ids);
    }
    for (const status of statuses) {
      const first = await reviews.list(actor, 'fIlTeR aPp', undefined, status);
      const next = await reviews.list(actor, 'Filter app', first.nextCursor, status);
      assert.equal(first.applications.length, 25);
      assert.equal(next.applications.length, 3);
      assert.deepEqual([...first.applications, ...next.applications].map(row => row.id), byStatus.get(status));
      assert.ok([...first.applications, ...next.applications].every(row => row.status === status));
      assert.equal(next.nextCursor, null);
      assert.deepEqual((await reviews.list(actor, '%_\\', undefined, status)).applications.map(row => row.id), [byStatus.get(status)![0]]);
      assert.equal((await reviews.list(actor, "' OR 1=1 --", undefined, status)).applications.length, 0);
    }
    assert.deepEqual(await reviews.list(actor, 'Filter app'), await reviews.list(actor, 'Filter app', undefined, ''));
    for (const status of [null, [], ['active'], {}, 'active,suspended', 'all', 'ACTIVE', "' OR true --"]) {
      await assert.rejects(reviews.list(actor, undefined, undefined, status), invalid('invalid_admin_status'));
    }
    await assert.rejects(reviews.list(owner, undefined, undefined, 'requested'), denied);
    await manageOperatorRole(pool, actor, 'revoke', 'support_reader', 'application-status-revoked');
    await assert.rejects(reviews.list(actor, undefined, undefined, 'active'), denied);
  } finally { await close(); }
});
