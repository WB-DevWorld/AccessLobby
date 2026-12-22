import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AvailabilityPanel } from '../components/ui';
import { adminRecordMissing } from '../lib/admin-model';

test('a missing record, a refusal and an outage stay apart', () => {
  assert.equal(adminRecordMissing(404), 'not-found');
  assert.equal(adminRecordMissing(403), 'forbidden');
  for (const status of [400, 401, 409, 429, 500, 503]) assert.equal(adminRecordMissing(status), 'unavailable');
  assert.doesNotMatch(renderToStaticMarkup(createElement(AvailabilityPanel, { title: 'a', description: 'b' })), /<button/);
});

test('no operator page blames the record and its access in one message', () => {
  const folder = new URL('../app/admin/', import.meta.url);
  const pages = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('page.tsx'));
  assert(pages.length > 15);
  for (const file of pages) assert.doesNotMatch(readFileSync(new URL(file.replaceAll('\\', '/'), folder), 'utf8'), /access may have changed/i, file);
});
