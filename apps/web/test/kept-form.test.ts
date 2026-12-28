import assert from 'node:assert/strict';
import test from 'node:test';
import { keepsForms, stillKept, type KeptForm } from '../lib/kept-form';

const kept: KeptForm = { person: 'one', path: '/contexts', action: '/contexts/action', names: '', hidden: '[]', at: 1_000_000, refused: true, values: ['Osu Library'] };
const now = { person: 'one', path: '/contexts', time: 1_060_000 };

test('JRN-001: typed values return only to the same person, page and refused form, for half an hour', () => {
  assert.equal(stillKept(kept, now), true);
  assert.equal(stillKept({ ...kept, refused: false }, now), false, 'a form that was not refused is never filled in again');
  assert.equal(stillKept(kept, { ...now, person: 'two' }), false);
  assert.equal(stillKept(kept, { ...now, path: '/apps' }), false);
  assert.equal(stillKept(kept, { ...now, time: 1_000_000 + 30 * 60_000 }), false);
});

test('JRN-001: operator forms are never kept', () => {
  assert.equal(keepsForms('/admin'), false); assert.equal(keepsForms('/admin/people/1'), false);
  assert.equal(keepsForms('/administration'), true); assert.equal(keepsForms('/contexts'), true);
});
