import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOrganizationMemberQuery, parseOrganizationInvitationQuery } from '../src/organization-workspace.js';
import { OrganizationError } from '../src/organizations.js';

const id = '11111111-1111-4111-8111-111111111111';
const invalid = (error: unknown) => error instanceof OrganizationError && error.status === 400 && error.code === 'invalid_organization_query';
test('organization workspace filters accept only bounded literal identifiers and supported role/status values', () => {
  assert.deepEqual(parseOrganizationMemberQuery(undefined), {});
  assert.deepEqual(parseOrganizationMemberQuery({ after: id, role: 'owner', personIdPrefix: 'ABCDABCD-1234' }),
    { after: id, role: 'owner', personIdPrefix: 'abcdabcd-1234' });
  for (const status of ['pending', 'expired', 'accepted', 'declined', 'revoked']) {
    assert.deepEqual(parseOrganizationInvitationQuery({ status, invitationId: id.toUpperCase() }), { status, invitationId: id });
  }
  assert.deepEqual(parseOrganizationInvitationQuery({ role: '', personIdPrefix: '', status: '' }), {});
  for (const query of [null, [], 'owner', { role: ['owner'] }, { after: [id] }, { personIdPrefix: ['abcd'] },
    { after: '' }, { after: 'https://outside.invalid/' }, { role: 'operator' }, { status: 'active' }, { personId: id },
    { personIdPrefix: 'abc' }, { personIdPrefix: 'abcd%' }, { personIdPrefix: 'abcd_' }, { personIdPrefix: 'abcd-' },
    { personIdPrefix: 'abcd\n' }, { personIdPrefix: 'a'.repeat(37) }, Object.create({ role: 'owner' })]) {
    assert.throws(() => parseOrganizationMemberQuery(query), invalid);
  }
  for (const query of [{ role: 'owner' }, { status: ['pending'] }, { status: 'PENDING' }, { invitationId: '' },
    { invitationId: '../invitations' }, { limit: '1000' }, { offset: '25' }]) {
    assert.throws(() => parseOrganizationInvitationQuery(query), invalid);
  }
});
