import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ownedApplicationFilters } from '../lib/owned-application-page';
import { developerEnvironments } from '../lib/developer-docs';
import { pluginService, withoutPrefill, wordpressPrefill } from '../lib/wordpress-plugin';

const site = 'https://shop.example.test';
const query = { platform: 'wordpress', name: 'Ama’s Shop', client: 'shop-example-test', callback: `${site}/wp-login.php?action=al_callback`,
  logout: `${site}/wp-login.php?action=al_signed_out`, backchannel: `${site}/wp-json/accesslobby/v1/backchannel-logout` };

test('the plugin’s link fills in the request form and leaves the page filters alone', () => {
  assert.deepEqual(wordpressPrefill(query), { name: 'Ama’s Shop', clientId: 'shop-example-test', callback: query.callback, logout: query.logout, backchannel: query.backchannel });
  assert.equal(ownedApplicationFilters(query), null);
  assert.deepEqual(ownedApplicationFilters(withoutPrefill({ ...query, status: 'active' })), { q: '', status: 'active' });
  assert.deepEqual(withoutPrefill({ surprise: 'x' }), { surprise: 'x' });
});

test('a link with other addresses fills in nothing', () => {
  for (const change of [{ platform: 'web' }, { callback: undefined }, { callback: [query.callback] }, { callback: query.callback.replace('https', 'http') },
    { logout: 'https://other.example.test/wp-login.php?action=al_signed_out' }, { backchannel: 'https://other.example.test/x' },
    { callback: `${site}/wp-login.php?action=logout` }, { callback: query.callback.replace('https://', 'https://a:b@') }, { logout: 'javascript:alert(1)' }])
    assert.equal(wordpressPrefill({ ...query, ...change } as Record<string, string | string[] | undefined>), null, JSON.stringify(change));
});

test('an unusable name or client ID is left for the person to type', () => {
  assert.equal(wordpressPrefill({ ...query, client: 'Not Valid' })?.clientId, '');
  assert.equal(wordpressPrefill({ ...query, name: 'a\u0000b' })?.name, '');
  assert.equal(wordpressPrefill({ ...query, name: 'x'.repeat(300) })?.name.length, 120);
});

test('the service named to the person is an option in the plugin', () => {
  const admin = readFileSync(new URL('../../../integrations/wordpress/src/Admin.php', import.meta.url), 'utf8');
  const config = readFileSync(new URL('../../../integrations/wordpress/src/Config.php', import.meta.url), 'utf8');
  for (const environment of developerEnvironments) {
    assert(admin.includes(`__( '${pluginService(environment.issuer)}', 'accesslobby-sso' )`));
    for (const address of [environment.issuer, environment.api, environment.web]) assert(config.includes(`'${address}'`), address);
  }
  assert.equal(pluginService('https://issuer.example.test'), null);
});

test('the download is the file its checksum describes', () => {
  const folder = new URL('../public/downloads/wordpress/', import.meta.url);
  const notice = JSON.parse(readFileSync(new URL('latest.json', folder), 'utf8'));
  assert.equal(notice.package, `https://app.accesslobby.com/downloads/wordpress/accesslobby-sso-${notice.version}.zip`);
  assert.equal(createHash('sha256').update(readFileSync(new URL(notice.package.split('/').pop(), folder))).digest('hex'), notice.sha256);
});
