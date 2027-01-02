import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = (folder: string) => readdirSync(join(web, folder), { recursive: true, encoding: 'utf8' }).map(name => join(folder, name));

// A fixed word never counts as the value of a folder like [id]: /organizations/create once matched
// /organizations/[id] and led to "not found".
test('every fixed link in the website leads to a page that exists', () => {
  const pages = new Set(files('app').filter(name => /(^|[\\/])(page|route)\.tsx?$/.test(name))
    .map(name => `/${relative('app', dirname(name)).split(/[\\/]/).filter(part => part && !part.startsWith('(')).join('/')}`));
  const missing: string[] = [];
  let links = 0;
  for (const name of [...files('app'), ...files('components')].filter(name => name.endsWith('.tsx'))) {
    for (const [, address] of readFileSync(join(web, name), 'utf8').matchAll(/<(?:Link|ArrowLink|a)\b[^>]*?\bhref=\{?["'](\/[^"']*)["']/g)) {
      links += 1;
      const path = address!.split(/[?#]/)[0]!;
      if (!pages.has(path) && !existsSync(join(web, 'public', path))) missing.push(`${name}: ${address}`);
    }
  }
  assert.ok(links > 100, `only ${links} links were read`);
  assert.deepEqual(missing, []);
});
