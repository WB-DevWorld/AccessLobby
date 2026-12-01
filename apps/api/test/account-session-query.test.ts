import assert from 'node:assert/strict';
import test from 'node:test';
import { accountSessionFilters, accountSessionQuery, accountSessionSearch } from '../src/account-session-query.js';
import { OperatorError } from '../src/operators.js';

const invalid = (code = 'invalid_account_session_query') => (error: unknown) =>
  error instanceof OperatorError && error.status === 400 && error.code === code;

test('own-session filters are bounded literal search and one explicit browser scope', () => {
  assert.deepEqual(accountSessionQuery({}), { after: undefined, filters: { q: '', browser: 'all' } });
  assert.deepEqual(accountSessionFilters({ q: '  Training %_\\  ', browser: 'current' }), { q: 'Training %_\\', browser: 'current' });
  assert.equal(accountSessionSearch('50%_\\ complete'), '%50\\%\\_\\\\ complete%');
  assert.equal(accountSessionSearch(''), null);
  for (const value of [null, [], Object.create({ q: 'inherited' }), { q: ['Training'] }, { q: {} }, { q: 'a'.repeat(81) },
    { q: 'hidden\nvalue' }, { q: 'null\0value' }, { browser: ['current'] }, { browser: 'other' }, { browser: true },
    { personId: 'foreign' }, { currentBrowser: true }]) assert.throws(() => accountSessionFilters(value), invalid());
  for (const value of [{ q: 'ok', personId: 'foreign' }, { after: undefined, unknown: '' }, ['after'], null]) {
    assert.throws(() => accountSessionQuery(value), invalid());
  }
  for (const after of ['', null, [], 'invalid', '1 OR 1=1']) assert.throws(() => accountSessionQuery({ after }), invalid('invalid_account_session_cursor'));
});
