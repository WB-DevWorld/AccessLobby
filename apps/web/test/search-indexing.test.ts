import assert from 'node:assert/strict';
import test from 'node:test';
import { publicBaseUrl, searchIndexingAllowed } from '../lib/search-indexing';

test('search indexing stays off unless an operator opts in exactly', () => {
  assert.equal(searchIndexingAllowed({}), false);
  assert.equal(searchIndexingAllowed({ WEB_SEARCH_INDEXING: '' }), false);
  assert.equal(searchIndexingAllowed({ WEB_SEARCH_INDEXING: 'true' }), false);
  assert.equal(searchIndexingAllowed({ WEB_SEARCH_INDEXING: 'allow' }), true);
});

test('a missing or malformed public base URL is ignored', () => {
  assert.equal(publicBaseUrl({}), undefined);
  assert.equal(publicBaseUrl({ WEB_BASE_URL: 'not a url' }), undefined);
  assert.equal(publicBaseUrl({ WEB_BASE_URL: 'https://app.example' })?.origin, 'https://app.example');
});
