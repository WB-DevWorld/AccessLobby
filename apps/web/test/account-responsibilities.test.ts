import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { accountResponsibilitiesContract, operatorRoleLabels, parseAccountResponsibilities } from '../lib/account-responsibilities';
import { operatorRoles } from '../lib/admin-model';

const id = '22222222-2222-4222-8222-222222222222';
const organization = { id, name: 'Sample organization', role: 'owner', soleOwner: true, applicationCount: 2 };
const application = { id, name: 'Sample app', clientId: 'sample-app', status: 'active' };
const payload = { contract: accountResponsibilitiesContract, truncated: false, organizations: [organization], applications: [application], operatorRoles: ['support_reader'] };

test('responsibilities parsing keeps only the fields the page shows', () => {
  assert.deepEqual(parseAccountResponsibilities({ ...payload, secret: 'never-shown' }), { truncated: false, organizations: [organization],
    applications: [{ id, name: 'Sample app', status: 'active' }], operatorRoles: ['support_reader'] });
});

test('a malformed reply is refused, never shown as "nothing depends on you"', () => {
  for (const bad of [null, {}, { ...payload, contract: 'x' }, { ...payload, organizations: undefined }, { ...payload, truncated: 0 },
    { ...payload, organizations: [{ ...organization, role: 'member' }] }, { ...payload, organizations: [{ ...organization, role: 'administrator' }] },
    { ...payload, organizations: [{ ...organization, applicationCount: -1 }] }, { ...payload, applications: [{ ...application, status: 'cancelled' }] },
    { ...payload, applications: [{ ...application, id: '../admin' }] }, { ...payload, operatorRoles: ['constructor'] }]) {
    assert.equal(parseAccountResponsibilities(bad), null);
  }
});

test('every operator role has a label, and the page is linked from the account menu and the deletion request', () => {
  assert.deepEqual(Object.keys(operatorRoleLabels).sort(), [...operatorRoles].sort());
  for (const file of ['../components/account-menu.tsx', '../app/identity/page.tsx']) {
    assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), /href="\/identity\/responsibilities"/);
  }
});
