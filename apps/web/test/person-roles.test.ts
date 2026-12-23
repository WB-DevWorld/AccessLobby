import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET } from '../app/admin/operators/person/route';
import { operatorRoles } from '../lib/admin-model';
import { parseOperatorDirectory } from '../lib/operator-access-directory';
import { lastDayOf, parsePersonRoles, parseRoleQuery, personRolesContract, personRolesPath, roleConsequences, roleCopy, type RolePreview } from '../lib/person-roles';
import { roleChangeNotices } from '../lib/platform-governance-action';

const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const preview: RolePreview = { operation: 'grant', role: 'application_reviewer', lastDay: '2027-01-05', effect: 'grant', expiresAt: '2027-01-06T00:00:00.000Z',
  otherHolders: 1, refusal: null, state: 'a'.repeat(64), secondPerson: null };
const answer = { contract: personRolesContract, personId: id, personStatus: 'active', self: false,
  roles: [{ role: 'support_reader', grantedAt: '2026-12-01T00:00:00Z', expiresAt: null, grantReference: 'ref-1234' }], preview };

test('the described change is read exactly, and anything else is not previewed', () => {
  assert.equal(parseRoleQuery({}), null);
  assert.equal(parseRoleQuery({ notice: 'granted' }), null);
  assert.deepEqual(parseRoleQuery({ operation: 'grant', role: 'support_reader', lastDay: '' }), { operation: 'grant', role: 'support_reader', lastDay: null });
  for (const query of [{ operation: 'grant' }, { operation: 'grant', role: 'x' }, { operation: 'grant', role: ['support_reader'] },
    { operation: 'grant', role: 'support_reader', lastDay: '2027-02-30' }, { operation: 'revoke', role: 'support_reader', lastDay: '2027-01-05' }]) assert.equal(parseRoleQuery(query), false);
  assert.equal(personRolesPath(id, { operation: 'grant', role: 'support_reader', lastDay: '2027-01-05' }), `/v1/admin/people/${id}/roles?operation=grant&role=support_reader&lastDay=2027-01-05`);
});

test('a preview answer is shown only when complete', () => {
  assert.equal(parsePersonRoles(answer)?.preview?.effect, 'grant');
  assert.equal(parsePersonRoles({ ...answer, preview: null })?.preview, null);
  for (const value of [null, { ...answer, contract: 'other' }, { ...answer, roles: [answer.roles[0], answer.roles[0]] }, { ...answer, preview: { ...preview, state: 'x' } },
    { ...answer, preview: { ...preview, otherHolders: -1 } }, { ...answer, preview: undefined }]) assert.equal(parsePersonRoles(value), null);
  assert.equal(lastDayOf(preview.expiresAt!), '2027-01-05');
});

test('consequences name an uncovered job, ended approvals and the power of an owner', () => {
  assert.match(roleConsequences(preview).join(' '), /need a new review/);
  assert.doesNotMatch(roleConsequences(preview).join(' '), /Nobody else/);
  assert.match(roleConsequences({ ...preview, otherHolders: 0 }).join(' '), /Nobody else holds this role/);
  assert.doesNotMatch(roleConsequences({ ...preview, otherHolders: 0, expiresAt: null }).join(' '), /Nobody else|new review/);
  assert.match(roleConsequences({ ...preview, role: 'platform_owner', expiresAt: null }).join(' '), /including you/);
  assert.deepEqual(roleConsequences({ ...preview, effect: 'none' }), []);
  assert.deepEqual(Object.keys(roleCopy), [...operatorRoles]);
});

test('an ended grant is never read as effective, and every refusal has its own words', () => {
  const directory = (grant: object) => parseOperatorDirectory({ contract: 'accesslobby.operator-directory.v0.1', nextCursor: null, operators: [{ personId: id, personStatus: 'active',
    grants: [{ role: 'support_reader', grantedAt: '2026-12-01T00:00:00Z', revokedAt: null, expiresAt: '2026-12-02T00:00:00Z', grantReference: 'ref-1234', revokeReference: null, ...grant }] }] });
  assert.ok(directory({ ended: true, effective: false }));
  assert.equal(directory({ ended: true, effective: true }), null);
  for (const code of ['self_role_change_forbidden', 'person_not_found', 'platform_owner_required', 'active_operator_person_required', 'last_platform_owner',
    'owner_role_cannot_end', 'invalid_role_end', 'stale_role_change', 'role_preview_required']) assert.ok(roleChangeNotices[code], code);
});

test('the typed ID opens that person’s roles and nothing else', () => {
  const go = (value: string) => GET(new Request(`https://web.example.test/admin/operators/person?personId=${encodeURIComponent(value)}`)).headers.get('location');
  assert.equal(go(` ${id.toUpperCase()} `), `/admin/people/${id}/roles`);
  for (const value of ['', 'abc', '//evil.example', `${id}/../x`]) assert.equal(go(value), '/admin/operators?notice=invalid_person_id');
});
