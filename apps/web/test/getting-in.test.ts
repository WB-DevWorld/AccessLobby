import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppCards } from '../components/app-cards';
import { needsEntryGrant } from '../lib/application-launch';
import { accountLoginReturn, invitationLoginReturn, operatorLoginReturn } from '../lib/auth-return';

const id = '11111111-1111-4111-8111-111111111111';
const app = { id, name: 'Sample app', admission: 'grant_required' as const, admitted: false };

test('a card the person cannot enter says who decides and links to the way in', () => {
  const html = renderToStaticMarkup(createElement(AppCards, { applications: [app] }));
  assert.match(html, /The team that runs this app decides who can/);
  assert.match(html, /href="#getting-in">How to get into Sample app</);
  assert.match(renderToStaticMarkup(createElement(AppCards, { applications: [app], compact: true })), /href="\/apps#getting-in"/);
});

test('the way in is offered only where asking can help', () => {
  assert.equal(needsEntryGrant(app), true);
  assert.match(renderToStaticMarkup(createElement(AppCards, { applications: [{ ...app, signupClosed: true }] })), /How to get into Sample app/);
  for (const change of [{ admitted: true }, { admission: 'authenticated_open' }]) {
    assert.equal(needsEntryGrant({ ...app, ...change }), false);
  }
});

test('signing in again can return to every signed-in page', () => {
  // Public pages, which need no sign-in, and the sign-out choice.
  const excluded = new Set(['/', '/business', '/products', '/directory', '/directory/sample-app', `/directory/organizations/${id}`, '/help', '/privacy', '/legal/[document]', '/trust', '/recovery', '/recovery/request', '/sign-out', '/apps/sharing/return', '/accounts/merge/closed',
    '/developers', '/developers/connect', '/developers/kits', '/developers/kits/php', '/developers/kits/python', '/developers/services', '/developers/organizations', '/developers/moving', '/developers/outages', '/developers/wordpress', '/developers/api', '/help/app/sample-app']);
  const pages = readdirSync(new URL('../app', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map(file => file.replaceAll('\\', '/')).filter(file => /(^|\/)page\.tsx$/.test(file))
    .map(file => `/${file.replace(/\/?page\.tsx$/, '')}`.replace('[id]', id).replace('[applicationId]', id).replace('[purposeCode]', 'sign_in').replace('[unitId]', id).replace('[installationId]', id).replace('[clientId]', 'sample-app')).filter(path => !excluded.has(path));
  assert(pages.length > 30);
  assert.deepEqual(pages.filter(path => !(invitationLoginReturn(path) ?? accountLoginReturn(path) ?? operatorLoginReturn(path))), []);
});
