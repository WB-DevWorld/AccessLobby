import assert from 'node:assert/strict';
import test from 'node:test';
import { adminListPath, adminNextHref } from '../lib/admin-model';
import { adminDirectoryFirstHref, adminDirectoryQuery } from '../lib/admin-directory-model';

const after = '18b72d01-8ac8-4afe-b75b-779c2ec09745';

test('directory status paths preserve search/status on next and first page and clear only the cursor', () => {
  for (const kind of ['people', 'organizations', 'applications'] as const) {
    const q = kind === 'people' ? '18b7' : '100%_tools\\Ghana';
    const expected = new URLSearchParams({ q, after, status: 'suspended' });
    assert.equal(adminListPath(kind, q, after, 'suspended'), `/v1/admin/${kind}?${expected}`);
    assert.equal(adminNextHref(kind, q, after, 'suspended'), `/admin/${kind}?${expected}`);
    assert.equal(adminDirectoryFirstHref(kind, q, 'suspended'), `/admin/${kind}?${new URLSearchParams({ q, status: 'suspended' })}`);
    assert.equal(adminListPath(kind, q, undefined, ''), adminListPath(kind, q, undefined));
    assert.equal(adminDirectoryQuery(kind, { q, after, status: 'suspended' })?.path, `/v1/admin/${kind}?${expected}`);
  }
  for (const status of ['requested', 'active', 'suspended', 'cancelled']) {
    assert.equal(adminListPath('applications', undefined, undefined, status), `/v1/admin/applications?status=${status}`);
  }
  assert.equal(adminDirectoryFirstHref('applications', undefined, 'cancelled'), '/admin/applications?status=cancelled');
});

test('directory query rejects unknown, repeated, malformed and cross-directory statuses', () => {
  for (const kind of ['people', 'organizations', 'applications'] as const) {
    for (const query of [null, [], 'status=active', { unknown: 'true' }, { limit: '10000' }, { 'status[]': 'active' },
      { q: ['a', 'b'] }, { after: [after, after] }, { status: ['active', 'active'] }, { status: { value: 'active' } },
      { status: null }, { status: 'all' }, { status: 'Active' }, { status: 'active ' }, { status: 'active,suspended' },
      { status: "active' OR true --" }, { status: 'active\n' }, { status: '/admin/audit' }]) {
      assert.equal(adminDirectoryQuery(kind, query), null, JSON.stringify(query));
    }
    assert.equal(adminDirectoryQuery(kind, { after: '//evil.invalid' }), null);
  }
  for (const kind of ['people', 'organizations'] as const) {
    assert.equal(adminDirectoryQuery(kind, { status: 'requested' }), null);
    assert.equal(adminDirectoryQuery(kind, { status: 'cancelled' }), null);
  }
  assert.equal(adminListPath('audit', undefined, undefined, 'active'), null);
  assert.equal(adminNextHref('applications', undefined, after, ['active']), null);
  assert.equal(adminDirectoryFirstHref('people', 'Alex', 'active'), '/admin/people?q=Alex&status=active');
  assert.equal(adminDirectoryFirstHref('people', 'A', 'active'), null);
});
