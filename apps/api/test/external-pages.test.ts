import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { pageHeaders, signedOutPage, signOutPage, tooManyPage, unavailablePage, unfinishedPage } from '../src/external-pages.js';
import { externalFixture } from './external-sign-in-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };

test('every page allows only its own style, has one heading and repeats nothing from a request (EXT-002)', () => {
  for (const html of [unfinishedPage('invalid_client'), unavailablePage, tooManyPage, signOutPage('<form></form>', true), signOutPage('<form></form>', false), signedOutPage(true), signedOutPage(false)]) {
    const style = /<style>(.*)<\/style>/.exec(html)![1]!;
    assert(pageHeaders['content-security-policy'].includes(createHash('sha256').update(style).digest('base64')));
    assert.equal(html.match(/<h1>/g)?.length, 1);
    assert(html.startsWith('<!doctype html><html lang="en">') && !/<script| style=| on\w+=/.test(html));
  }
  assert(unfinishedPage('invalid_client').includes('invalid_client'));
  assert(!unfinishedPage('<b>x</b>').includes('<b>'));
});

test('a person chooses between leaving one app and all of them, and only those apps are told', live, () => externalFixture(async f => {
  const company = (await f.organizations.create(f.owner, 'Seller')).id;
  const [app, other] = [await f.app(company), await f.app(company)], browser = f.browser();
  for (const one of [app, other]) { f.allow(one.id); await f.complete(one, await browser.signIn(one)); }
  const leave = async (all: boolean) => {
    const asked = await browser.get(`${f.service.origin}/session/end?client_id=${app.clientId}`);
    assert.match(asked.text, /Sign out of this app\?/);
    const xsrf = /name="xsrf" value="([^"]+)"/.exec(asked.text)![1]!;
    return browser.follow(`${f.service.origin}/session/end/confirm`, new URLSearchParams({ xsrf, ...(all ? { logout: 'yes' } : {}) }));
  };
  assert.match((await leave(false)).text, /You signed out of this app/);
  assert.deepEqual([...f.ended.keys()], [app.clientId]);
  assert.match((await leave(true)).text, /You signed out of your apps/);
  assert.deepEqual([...f.ended.keys()].sort(), [app.clientId, other.clientId].sort());
}));
