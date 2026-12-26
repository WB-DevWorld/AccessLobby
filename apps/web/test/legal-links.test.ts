import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { adminContract, type AdminAccess } from '../lib/admin-model';
import { adminLegalLinksContract, defaultLegalLinks, getLegalLinks, handleLegalLinksUpdate, legalLinkDefaults, legalLinksContract,
  parseAdminLegalLinks, parseLegalLinks, resetLegalLinksCache, safeLegalAnchorText, safeLegalUrl, safeSupportUrl, supportUrlFromForm } from '../lib/legal-links';
import { PublicShell } from '../components/public-shell';
import LegalPage from '../app/legal/[document]/page';
import { legalPages, ownLegalPage, parseLegalText } from '../lib/legal-text';
import { legalText } from '../lib/legal-text.generated';

const origin = 'https://accesslobby.example.test';
const privacyUrl = 'https://legal.accesslobby.com/privacy', termsUrl = 'https://legal.accesslobby.com/terms';
const configured = { contract: legalLinksContract, privacy: { url: privacyUrl, anchorText: 'Privacy policy', source: 'configured' },
  terms: { url: termsUrl, anchorText: 'Terms of use', source: 'configured' } };
const access: AdminAccess = { contract: adminContract, roles: ['application_operator'], capabilities: { read: true, reviewApplications: false, managePeople: false, activateApplications: true } };
const reader: AdminAccess = { ...access, roles: ['support_reader'], capabilities: { ...access.capabilities, activateApplications: false } };
const document = (url: string | null, anchorText: string | null) => ({ url, anchorText, needsReview: false,
  updatedAt: url ? '2026-12-12T18:00:00.000Z' : null, updatedBy: url ? '18b72d01-8ac8-4afe-b75b-779c2ec09745' : null, reference: url ? 'issue:10-legal' : null });
const adminDetail = (privacy = document(privacyUrl, 'Privacy policy'), terms = document(termsUrl, 'Terms of use')) => ({
  contract: adminLegalLinksContract, documents: { privacy, terms }, defaults: legalLinkDefaults, effective: configured, version: 'b'.repeat(64), canManage: true });
const fields = { privacyUrl, privacyAnchorText: 'Privacy policy', termsUrl, termsAnchorText: 'Terms of use', expectedVersion: 'a'.repeat(64), reference: 'issue:10-legal' };
function request(values: Record<string, string> = fields, from: string | null = origin, type = 'application/x-www-form-urlencoded') {
  return new Request(origin + '/admin/legal/action', { method: 'POST', headers: { ...(from === null ? {} : { origin: from }), 'content-type': type },
    body: new URLSearchParams(values) });
}
const ready = async () => ({ state: 'ready' as const, access });

test('legal URLs and link text accept only public HTTPS pages and plain short text', () => {
  for (const good of [privacyUrl, 'https://accesslobby.com/legal?doc=terms#top']) assert.equal(safeLegalUrl(good), good);
  for (const bad of ['http://accesslobby.com/p', 'javascript:alert(1)', '//accesslobby.com/p', 'https://user:pw@accesslobby.com/p', 'https://accesslobby.com:444/p',
    'https://10.0.0.1/p', 'https://[::1]/p', 'https://localhost/p', 'https://box.internal/p', 'https://example.test/p', 'https://accesslobby.com/"x', null, 7]) {
    assert.equal(safeLegalUrl(bad), null, String(bad));
  }
  assert.equal(safeLegalAnchorText('Terms of use'), 'Terms of use');
  for (const bad of ['x', ' Terms', 'Terms  of', '<b>Terms</b>', 'a'.repeat(81), 'a\nb', null]) assert.equal(safeLegalAnchorText(bad), null);
});

test('public links fall back per document to the text on this website', () => {
  assert.deepEqual(parseLegalLinks(configured), { privacy: configured.privacy, terms: configured.terms });
  assert.deepEqual(parseLegalLinks(null), defaultLegalLinks);
  assert.deepEqual(parseLegalLinks({ ...configured, contract: 'other' }), defaultLegalLinks);
  const partial = parseLegalLinks({ ...configured, terms: { url: 'http://insecure.accesslobby.com/t', anchorText: 'Terms', source: 'configured' } });
  assert.deepEqual(partial, { privacy: configured.privacy, terms: defaultLegalLinks.terms });
  assert.equal(defaultLegalLinks.privacy.url, '/legal/privacy');
  // The API gives its default as a full address, for connected apps. On the website it stays the short one.
  assert.deepEqual(parseLegalLinks({ ...configured, terms: { url: 'https://accesslobby.com/legal/terms', anchorText: 'Our terms', source: 'default' } }).terms,
    { url: '/legal/terms', anchorText: 'Our terms', source: 'default' });
});

test('the public read is cached briefly and fails safe to the defaults', async () => {
  const previous = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = 'http://api.internal.example.test:3001';
  let calls = 0;
  const ok = (async (url: string) => { calls++; assert.equal(url, 'http://api.internal.example.test:3001/v1/legal-links'); return Response.json(configured); }) as unknown as typeof fetch;
  const down = (async () => { calls++; throw new Error('down'); }) as unknown as typeof fetch;
  try {
    resetLegalLinksCache();
    assert.deepEqual(await getLegalLinks(1_000, ok), parseLegalLinks(configured));
    assert.deepEqual(await getLegalLinks(30_000, down), parseLegalLinks(configured));
    assert.equal(calls, 1);
    assert.deepEqual(await getLegalLinks(62_000, down), defaultLegalLinks);
    assert.equal(calls, 2);
    assert.deepEqual(await getLegalLinks(70_000, ok), defaultLegalLinks, 'A failure is cached for a short time');
    assert.deepEqual(await getLegalLinks(78_000, ok), parseLegalLinks(configured));
    assert.equal(calls, 3);
  } finally { resetLegalLinksCache(); if (previous === undefined) delete process.env.API_INTERNAL_URL; else process.env.API_INTERNAL_URL = previous; }
});

test('the website copy of the legal texts is the one in docs/legal', () => {
  const file = (name: string) => readFileSync(new URL(`../../../docs/legal/${name}.md`, import.meta.url), 'utf8').trimEnd().split('\n');
  // After a change run: node infra/scripts/sync-legal-text.mjs
  assert.deepEqual([...legalText.privacy], file('privacy-notice')); assert.deepEqual([...legalText.terms], file('terms-of-service'));
  assert.equal(legalPages.privacy.title, 'AccessLobby privacy notice');
  // Nothing in the files uses a shape the page would show as raw Markdown.
  for (const page of Object.values(legalPages)) for (const block of page.blocks) if (block.kind === 'paragraph') assert.doesNotMatch(block.text, /^(#|\d+\. |\* |!|<)/);
  assert.equal(parseLegalText(['# Terms', '', 'Reviewed.']).draft, false);
});

test('/legal shows our own text, sends people to a linked page and never to itself', async () => {
  const previous = { api: process.env.API_INTERNAL_URL, web: process.env.WEB_BASE_URL, fetch: globalThis.fetch };
  delete process.env.API_INTERNAL_URL; process.env.WEB_BASE_URL = 'https://accesslobby.com'; resetLegalLinksCache();
  const open = (document: string) => LegalPage({ params: Promise.resolve({ document }) });
  try {
    const html = renderToStaticMarkup(await open('terms'));
    assert.match(html, /This is a draft and not in force/); assert.match(html, /href="\/legal\/privacy">privacy notice/);
    assert.match(html, /<dt>Provider/); assert.match(html, /Not decided yet: governing law/); assert.doesNotMatch(html, /OWNER TO CONFIRM|\*\*|github\.com/);
    assert.match(renderToStaticMarkup(await open('privacy')), /data-label="How long"/);
    for (const name of ['cookies', 'Privacy', '../privacy', '']) await assert.rejects(open(name), (error: { digest?: string }) => /404/.test(error.digest ?? ''));
    process.env.API_INTERNAL_URL = 'http://api.internal.example.test:3001';
    globalThis.fetch = (async () => Response.json({ ...configured, terms: { url: 'https://accesslobby.com/legal/terms', anchorText: 'Terms', source: 'configured' } })) as typeof fetch;
    resetLegalLinksCache();
    await assert.rejects(open('privacy'), (error: { digest?: string }) => { assert.equal(error.digest?.split(';')[2], privacyUrl); return true; });
    assert.match(renderToStaticMarkup(await open('terms')), /AccessLobby terms of service/);
  } finally {
    globalThis.fetch = previous.fetch; resetLegalLinksCache();
    if (previous.api === undefined) delete process.env.API_INTERNAL_URL; else process.env.API_INTERNAL_URL = previous.api;
    if (previous.web === undefined) delete process.env.WEB_BASE_URL; else process.env.WEB_BASE_URL = previous.web;
  }
  assert.equal(ownLegalPage('https://other.example.com/legal/terms', 'https://accesslobby.com'), false);
});

test('the footer shows configured links directly, and stable addresses otherwise', () => {
  const fallback = renderToStaticMarkup(createElement(PublicShell, null, 'Body'));
  assert.match(fallback, /<a href="\/legal\/privacy">Privacy notice<\/a>/);
  assert.match(fallback, /<a href="\/legal\/terms">Terms of service<\/a>/);
  assert.match(fallback, /href="\/privacy"/);
  const html = renderToStaticMarkup(createElement(PublicShell, { legal: { ...parseLegalLinks(configured), terms: { url: termsUrl, anchorText: 'Terms & <rules>', source: 'configured' as const } }, children: 'Body' }));
  assert.match(html, /<a href="https:\/\/legal\.accesslobby\.com\/privacy" rel="noopener noreferrer">Privacy policy<\/a>/);
  assert.match(html, /Terms &amp; &lt;rules&gt;/);
});

test('admin parser keeps stored values, the effective links and manage capability', () => {
  const parsed = parseAdminLegalLinks(adminDetail());
  assert.equal(parsed?.documents.privacy.url, privacyUrl); assert.equal(parsed?.effective.terms.anchorText, 'Terms of use'); assert.equal(parsed?.canManage, true);
  assert.equal(parseAdminLegalLinks({ ...adminDetail(), version: 'short' }), null);
  assert.equal(parseAdminLegalLinks({ ...adminDetail(), contract: legalLinksContract }), null);
  assert.equal(parseAdminLegalLinks(adminDetail({ ...document(privacyUrl, 'Privacy'), reference: null })), null);
  assert.equal(parseAdminLegalLinks(adminDetail(document('http://bad.accesslobby.com/p', 'Privacy'))), null);
  assert.equal(parseAdminLegalLinks(adminDetail({ ...document('http://bad.accesslobby.com/p', 'Privacy'), needsReview: true }))?.documents.privacy.url, null);
});

test('legal link changes require origin, an application operator and a valid form, and report only a matching result', async () => {
  let sent: unknown = null;
  const api = async (_path: string, init: { method: string; body: object }) => { sent = init.body; return Response.json({ ...adminDetail(), changed: true }); };
  const location = (response: Response) => new URL(response.headers.get('location')!, origin);

  assert.equal((await handleLegalLinksUpdate(request(fields, 'https://evil.example.test'), origin, { getAccess: ready, api })).status, 403);
  assert.equal((await handleLegalLinksUpdate(request(fields, null), origin, { getAccess: ready, api })).status, 403);
  assert.equal((await handleLegalLinksUpdate(request(), origin, { getAccess: async () => ({ state: 'ready', access: reader }), api })).status, 403);
  assert.equal((await handleLegalLinksUpdate(request(), origin, { getAccess: async () => ({ state: 'forbidden' }), api })).status, 403);
  assert.equal((await handleLegalLinksUpdate(request(), origin, { getAccess: async () => ({ state: 'unavailable' }), api })).status, 503);
  const stepUp = await handleLegalLinksUpdate(request(), origin, { getAccess: async () => ({ state: 'forbidden', reason: 'operator-step-up-required' }), api });
  assert.equal(stepUp.status, 303); assert.match(stepUp.headers.get('location')!, /admin%2Flegal|\/admin\/legal/);
  const signedOut = await handleLegalLinksUpdate(request(), origin, { getAccess: async () => ({ state: 'signed-out' }), api });
  assert.equal(location(signedOut).searchParams.get('notice'), 'action_not_saved');
  for (const values of [{ ...fields, extra: 'x' }, { ...fields, reference: 'free text' }, { ...fields, expectedVersion: '0' }]) {
    assert.equal((await handleLegalLinksUpdate(request(values), origin, { getAccess: ready, api })).status, 400);
  }
  const { reference: _omit, ...missing } = fields;
  assert.equal((await handleLegalLinksUpdate(request(missing as Record<string, string>), origin, { getAccess: ready, api })).status, 400);
  assert.equal((await handleLegalLinksUpdate(request(fields, origin, 'application/json'), origin, { getAccess: ready, api })).status, 400);
  assert.equal(sent, null);

  const badUrl = await handleLegalLinksUpdate(request({ ...fields, privacyUrl: 'http://accesslobby.com/p' }), origin, { getAccess: ready, api });
  assert.equal(location(badUrl).searchParams.get('notice'), 'invalid_legal_link_url');
  const badText = await handleLegalLinksUpdate(request({ ...fields, termsAnchorText: '<b>x</b>' }), origin, { getAccess: ready, api });
  assert.equal(location(badText).searchParams.get('notice'), 'invalid_legal_link_text');
  assert.equal(sent, null);

  const saved = await handleLegalLinksUpdate(request(), origin, { getAccess: ready, api });
  assert.equal(saved.status, 303); assert.equal(location(saved).pathname, '/admin/legal'); assert.equal(location(saved).searchParams.get('notice'), 'saved');
  assert.deepEqual(sent, { expectedVersion: 'a'.repeat(64), reference: 'issue:10-legal',
    privacy: { url: privacyUrl, anchorText: 'Privacy policy' }, terms: { url: termsUrl, anchorText: 'Terms of use' } });

  // Blank fields reset to the repository default (null), and a differing result is never reported as saved.
  const reset = await handleLegalLinksUpdate(request({ ...fields, termsUrl: '', termsAnchorText: '  ' }), origin, { getAccess: ready, api });
  assert.deepEqual((sent as { terms: unknown }).terms, { url: null, anchorText: null });
  assert.equal(location(reset).searchParams.get('notice'), 'unavailable');

  const stale = await handleLegalLinksUpdate(request(), origin, { getAccess: ready, api: async () => Response.json({ error: 'stale_legal_links', requestId: 'r' }, { status: 409 }) });
  assert.equal(location(stale).searchParams.get('notice'), 'stale_legal_links');
  const lost = await handleLegalLinksUpdate(request(), origin, { getAccess: ready, api: async () => { throw new Error('lost'); } });
  assert.equal(location(lost).searchParams.get('notice'), 'unavailable');
  const denied = await handleLegalLinksUpdate(request(), origin, { getAccess: ready, api: async () => Response.json({ error: 'operator_step_up_required' }, { status: 403 }) });
  assert.equal(denied.status, 303);
  const unchanged = await handleLegalLinksUpdate(request(), origin, { getAccess: ready, api: async () => Response.json({ ...adminDetail(), changed: false }) });
  assert.equal(location(unchanged).searchParams.get('notice'), 'unchanged');
});

test('the support contact accepts an email address or an HTTPS page and is optional in the form', async () => {
  let sent: Record<string, unknown> | null = null;
  const reply = (support: { url: string | null; anchorText: string | null }) => async (_path: string, init: { method: string; body: object }) => {
    sent = init.body as Record<string, unknown>;
    const detail = adminDetail();
    return Response.json({ ...detail, documents: { ...detail.documents, support: { ...support, needsReview: false,
      updatedAt: '2026-12-17T00:00:00.000Z', updatedBy: '11111111-1111-4111-8111-111111111111', reference: 'issue:10-legal' } }, changed: true });
  };
  const location = (response: Response) => new URL(response.headers.get('location')!, origin);
  const email = await handleLegalLinksUpdate(request({ ...fields, supportUrl: 'support@accesslobby.com', supportAnchorText: '' }), origin,
    { getAccess: ready, api: reply({ url: 'mailto:support@accesslobby.com', anchorText: null }) });
  assert.deepEqual(sent!.support, { url: 'mailto:support@accesslobby.com', anchorText: null });
  assert.equal(location(email).searchParams.get('notice'), 'saved');
  sent = null;
  const bad = await handleLegalLinksUpdate(request({ ...fields, supportUrl: 'mailto:a@accesslobby.com?cc=b@x.com', supportAnchorText: '' }), origin,
    { getAccess: ready, api: reply({ url: null, anchorText: null }) });
  assert.equal(location(bad).searchParams.get('notice'), 'invalid_support_contact'); assert.equal(sent, null);
  assert.equal((await handleLegalLinksUpdate(request({ ...fields, supportUrl: '' }), origin, { getAccess: ready, api: reply({ url: null, anchorText: null }) })).status, 400,
    'Both support fields are needed together');
  assert.equal(supportUrlFromForm('https://accesslobby.com/support'), 'https://accesslobby.com/support');
  assert.equal(supportUrlFromForm('not an address'), null);
  assert.deepEqual(parseLegalLinks({ contract: legalLinksContract, ...defaultLegalLinks, support: { url: 'mailto:support@accesslobby.com', anchorText: 'Email us', source: 'configured' } }).support,
    { url: 'mailto:support@accesslobby.com', anchorText: 'Email us' });
  assert.equal(parseLegalLinks({ contract: legalLinksContract, ...defaultLegalLinks, support: { url: 'javascript:alert(1)', anchorText: 'x y' } }).support, undefined);
  assert.equal(safeSupportUrl('mailto:support@site.test'), null);
});

test('the footer leads to the status page, which runs outside AccessLobby', () => {
  const html = renderToStaticMarkup(createElement(PublicShell, null, 'Page'));
  assert.match(html, /<a href="https:\/\/status\.accesslobby\.com">Service status<\/a>/);
});
