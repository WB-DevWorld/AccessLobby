import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductFamilyList } from '../components/product-families';
import { productFamilies, productStateLabel } from '../lib/products';

test('the seven families the owner chose are shown, in order', () => {
  assert.deepEqual(productFamilies.map(family => family.name), ['Accounts', 'Organizations', 'Identity Infrastructure',
    'Trust and Governance', 'Discovery', 'Intelligence', 'Machine Identity']);
  const html = renderToStaticMarkup(createElement(ProductFamilyList, {}));
  for (const family of productFamilies) {
    assert(html.includes(`href="/products#${family.slug}"`));
    assert(html.includes(productStateLabel[family.state]));
  }
});

test('a family that is not available offers nothing to use, and no family hides its limits', () => {
  for (const family of productFamilies) {
    const planned = family.state === 'planned';
    assert.equal(family.now.length === 0, planned, family.name);
    assert.equal(family.action === undefined, planned, family.name);
    assert(family.later.length > 0 || family.state === 'available', family.name);
  }
});

test('every action leads to a page that exists', () => {
  for (const { action } of productFamilies) {
    if (action) assert(existsSync(new URL(`../app${action.href}/page.tsx`, import.meta.url)), action.href);
  }
});
