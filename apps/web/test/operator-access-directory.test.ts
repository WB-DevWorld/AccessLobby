import assert from 'node:assert/strict';
import { test } from 'node:test';
import { operatorDirectoryPath, parseOperatorDirectory } from '../lib/operator-access-directory.js';
const id = '11111111-2222-4333-8444-555555555555';
const response = () => ({ contract: 'accesslobby.operator-directory.v0.1', operators: [{ personId: id, personStatus: 'active',
  grants: [{ role: 'support_reader', grantedAt: '2026-11-28T00:00:00.000Z', revokedAt: null, expiresAt: null, ended: false, grantReference: 'qualified-reference', revokeReference: null, effective: true }] }], nextCursor: null });
test('operator directory paths retain native filters in keyset links and refuse malformed input', () => {
  assert.equal(operatorDirectoryPath({ q: 'ABCD', role: 'identity_operator', state: 'revoked' }, true, id),
    '/admin/operators?q=ABCD&role=identity_operator&state=revoked&after=' + id);
  for (const input of [{ role: 'owner' }, { state: 'unknown' }, { q: 'a' }, { after: ['x'] }, { unknown: 'x' }]) assert.equal(operatorDirectoryPath(input), null);
  assert.equal(operatorDirectoryPath({ q: ' Ama Mensah ' }), '/v1/admin/operators?q=Ama+Mensah&state=active');
});
test('operator directory only accepts coherent bounded role grants and current effective status', () => {
  assert(parseOperatorDirectory(response()));
  const suspended = response(); suspended.operators[0]!.personStatus = 'suspended';
  assert.equal(parseOperatorDirectory(suspended), null);
  suspended.operators[0]!.grants[0]!.effective = false; assert(parseOperatorDirectory(suspended));
  const duplicate = response(); duplicate.operators.push(duplicate.operators[0]!); assert.equal(parseOperatorDirectory(duplicate), null);
  const badRole = response(); badRole.operators[0]!.grants[0]!.role = 'owner'; assert.equal(parseOperatorDirectory(badRole), null);
  const badDate = response(); badDate.operators[0]!.grants[0]!.grantedAt = 'invalid'; assert.equal(parseOperatorDirectory(badDate), null);
  const badReference = response(); badReference.operators[0]!.grants[0]!.grantReference = '<script>private</script>'; assert.equal(parseOperatorDirectory(badReference), null);
});
