import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { legalAnchorText, legalLinkDefaults, legalLinkUrl, legalTextIsDraft, LegalLinksStore, ownLegalPage, resolvedLegalLinks, supportContactUrl } from '../src/legal-links.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';

const enabled = { skip: !process.env.TEST_DATABASE_URL };
const rejected = (code: string) => (error: unknown) => error instanceof OperatorError && error.code === code;
const privacyUrl = 'https://legal.accesslobby.com/privacy';
const termsUrl = 'https://legal.accesslobby.com/terms?version=1';

async function fixture() {
  const database = await openIsolatedDatabase(), { pool } = database;
  const operator = randomUUID(), reader = randomUUID(), person = randomUUID();
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[operator, reader, person]]);
  await manageOperatorRole(pool, operator, 'grant', 'application_operator', 'legal-links-operator-fixture');
  await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'legal-links-reader-fixture');
  return { ...database, operator, reader, person, store: new LegalLinksStore(pool, new OperatorStore(pool)) };
}
const body = (expectedVersion: string, overrides: Record<string, unknown> = {}) => ({
  privacy: { url: privacyUrl, anchorText: 'Privacy policy' }, terms: { url: termsUrl, anchorText: 'Terms of use' },
  expectedVersion, reference: 'issue:10-legal-links', ...overrides });

test('legal link URLs accept only canonical public HTTPS pages', () => {
  for (const good of [privacyUrl, termsUrl, legalLinkDefaults.privacy.url, legalLinkDefaults.terms.url, 'https://accesslobby.com/legal#privacy']) {
    assert.equal(legalLinkUrl(good), good, good);
  }
  for (const bad of ['http://accesslobby.com/privacy', 'https://user:pass@accesslobby.com/p', 'https://accesslobby.com:8443/p',
    'https://127.0.0.1/privacy', 'https://[::1]/privacy', 'https://localhost/privacy', 'https://intranet.internal/p', 'https://site.local/p',
    'https://ACCESSLOBBY.com/p', 'https://accesslobby.com/a b', 'javascript:alert(1)', 'https://accesslobby.com/"x', 'https://accesslobby.com/<x>',
    'https://example.test/privacy', 'https://x', ' https://accesslobby.com/p', 'https://accesslobby.com/' + 'a'.repeat(2048), 42, null]) {
    assert.equal(legalLinkUrl(bad), null, String(bad));
  }
  assert.equal(legalAnchorText('Privacy notice'), 'Privacy notice');
  for (const bad of ['', 'x', ' padded', 'two  spaces', '<b>x</b>', 'a'.repeat(81), 'line\nbreak', 7]) assert.equal(legalAnchorText(bad), null);
});

test('resolution falls back to the repository drafts and ignores corrupt stored values', () => {
  const empty = resolvedLegalLinks({});
  assert.deepEqual(empty.privacy, { ...legalLinkDefaults.privacy, source: 'default' });
  assert.deepEqual(empty.terms, { ...legalLinkDefaults.terms, source: 'default' });
  assert.match(empty.privacy.url, /^https:\/\/github\.com\/WB-DevWorld\/AccessLobby\/blob\/main\/docs\/legal\/privacy-notice\.md$/);
  const corrupt = resolvedLegalLinks({ privacy: { document: 'privacy', url: 'http://plain.example.com', anchor_text: '<script>',
    revision: '1', updated_by: randomUUID(), updated_at: new Date(), reference: 'fixture' } });
  assert.deepEqual(corrupt.privacy, { ...legalLinkDefaults.privacy, source: 'default' });
});

test('only an application operator changes legal links; every change is audited and readable publicly', enabled, async () => {
  const f = await fixture(); try {
    assert.deepEqual(await f.store.public(), resolvedLegalLinks({}));
    const initial = await f.store.detail(f.reader);
    assert.equal(initial.canManage, false); assert.equal(initial.documents.privacy.url, null); assert.match(initial.version, /^[a-f0-9]{64}$/);
    assert.equal((await f.store.detail(f.operator)).canManage, true);
    await assert.rejects(f.store.detail(f.person), rejected('operator_access_denied'));
    for (const actor of [f.reader, f.person]) await assert.rejects(f.store.update(actor, body(initial.version)), rejected('operator_access_denied'));

    for (const invalid of [null, [], {}, { ...body(initial.version), extra: true }, body('0'.repeat(63)), body(initial.version, { reference: 'free text' }),
      body(initial.version, { privacy: { url: privacyUrl } }), body(initial.version, { terms: { url: termsUrl, anchorText: 'x', more: 1 } })]) {
      await assert.rejects(f.store.update(f.operator, invalid), rejected('invalid_legal_links'));
    }
    await assert.rejects(f.store.update(f.operator, body(initial.version, { privacy: { url: 'http://accesslobby.com/p', anchorText: null } })), rejected('invalid_legal_link_url'));
    await assert.rejects(f.store.update(f.operator, body(initial.version, { terms: { url: null, anchorText: '<i>' } })), rejected('invalid_legal_link_text'));
    await assert.rejects(f.store.update(f.operator, body('a'.repeat(64))), rejected('stale_legal_links'));
    assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM platform_legal_links')).rows[0].count, 0);

    const saved = await f.store.update(f.operator, body(initial.version));
    assert.equal(saved.changed, true); assert.notEqual(saved.version, initial.version);
    assert.deepEqual(saved.documents.privacy, { url: privacyUrl, anchorText: 'Privacy policy', needsReview: false,
      updatedAt: saved.documents.privacy.updatedAt, updatedBy: f.operator, reference: 'issue:10-legal-links' });
    assert.deepEqual(await f.store.public(), { contract: 'accesslobby.legal-links.v0.1',
      privacy: { url: privacyUrl, anchorText: 'Privacy policy', source: 'configured' }, terms: { url: termsUrl, anchorText: 'Terms of use', source: 'configured' }, support: null });
    const audit = (await f.pool.query(`SELECT actor_person_id,action,target_type,target_id,reference FROM operator_audit_events
      WHERE target_type='legal_link' ORDER BY target_id`)).rows;
    assert.deepEqual(audit, [
      { actor_person_id: f.operator, action: 'platform.legal_link_set', target_type: 'legal_link', target_id: 'privacy', reference: 'issue:10-legal-links' },
      { actor_person_id: f.operator, action: 'platform.legal_link_set', target_type: 'legal_link', target_id: 'terms', reference: 'issue:10-legal-links' }]);

    // An exact retry with the old version changes nothing and writes no audit row.
    const retry = await f.store.update(f.operator, body(initial.version));
    assert.equal(retry.changed, false); assert.equal(retry.version, saved.version);
    // A different change against the old version is stale.
    await assert.rejects(f.store.update(f.operator, body(initial.version, { terms: { url: null, anchorText: null } })), rejected('stale_legal_links'));

    // Resetting one document returns it to the repository default and audits only that document.
    const reset = await f.store.update(f.operator, body(saved.version, { terms: { url: null, anchorText: null }, reference: 'issue:10-reset-terms' }));
    assert.equal(reset.changed, true);
    assert.deepEqual((await f.store.public()).terms, { ...legalLinkDefaults.terms, source: 'default' });
    const resetAudit = (await f.pool.query("SELECT action,target_id FROM operator_audit_events WHERE reference='issue:10-reset-terms'")).rows;
    assert.deepEqual(resetAudit, [{ action: 'platform.legal_link_reset', target_id: 'terms' }]);
    assert.equal((await f.pool.query("SELECT revision::int AS revision FROM platform_legal_links WHERE document='terms'")).rows[0].revision, 2);

    // The database refuses values the API would never write.
    await assert.rejects(f.pool.query("UPDATE platform_legal_links SET url='http://accesslobby.com/p' WHERE document='privacy'"), (error: any) => error.code === '23514');
    await assert.rejects(f.pool.query("INSERT INTO platform_legal_links(document,updated_by,reference) VALUES('cookies',$1,'fixture-ref')", [f.operator]), (error: any) => error.code === '23514');

    // A revoked grant ends write authority at once.
    await manageOperatorRole(f.pool, f.operator, 'revoke', 'application_operator', 'legal-links-revoke-fixture');
    await assert.rejects(f.store.update(f.operator, body(reset.version, { reference: 'issue:10-after-revoke' })), rejected('operator_access_denied'));
  } finally { await f.close(); }
});

test('the support contact is an HTTPS page or a plain mailto address', () => {
  for (const good of ['mailto:support@accesslobby.com', 'mailto:help.desk+al@mail.accesslobby.com', 'https://accesslobby.com/support']) {
    assert.equal(supportContactUrl(good), good, good);
  }
  for (const bad of ['support@accesslobby.com', 'mailto:support@accesslobby.com?cc=x@y.com', 'mailto:a@b@accesslobby.com', 'mailto:support@localhost',
    'mailto:support@site.test', 'mailto: support@accesslobby.com', 'mailto:support@accesslobby', 'http://accesslobby.com/support', 'javascript:alert(1)', 42, null]) {
    assert.equal(supportContactUrl(bad), null, String(bad));
  }
  assert.equal(resolvedLegalLinks({}).support, null);
});

test('an operator sets and clears the support contact; earlier web releases that omit it leave it unchanged', enabled, async () => {
  const f = await fixture(); try {
    const initial = await f.store.detail(f.operator);
    assert.equal(initial.documents.support.url, null);
    await assert.rejects(f.store.update(f.operator, body(initial.version, { support: { url: 'mailto:support@accesslobby.com?subject=x', anchorText: null } })), rejected('invalid_support_contact'));
    await assert.rejects(f.store.update(f.operator, body(initial.version, { support: { url: 'mailto:support@accesslobby.com' } })), rejected('invalid_legal_links'));
    const saved = await f.store.update(f.operator, body(initial.version, { support: { url: 'mailto:support@accesslobby.com', anchorText: null } }));
    assert.equal(saved.changed, true);
    assert.deepEqual((await f.store.public()).support, { url: 'mailto:support@accesslobby.com', anchorText: 'Contact support', source: 'configured' });
    const audit = (await f.pool.query("SELECT action FROM operator_audit_events WHERE target_type='legal_link' AND target_id='support'")).rows;
    assert.deepEqual(audit, [{ action: 'platform.legal_link_set' }]);
    // An earlier web release sends only privacy and terms: the support contact stays.
    const legacy = await f.store.update(f.operator, body(saved.version, { privacy: { url: null, anchorText: null }, reference: 'issue:10-legacy-web' }));
    assert.equal(legacy.changed, true);
    assert.equal((await f.store.public()).support?.url, 'mailto:support@accesslobby.com');
    const cleared = await f.store.update(f.operator, body(legacy.version, { privacy: { url: null, anchorText: null }, support: { url: null, anchorText: null }, reference: 'issue:10-clear-support' }));
    assert.equal(cleared.changed, true);
    assert.equal((await f.store.public()).support, null);
    // The database refuses a mailto link for a legal document.
    await assert.rejects(f.pool.query("UPDATE platform_legal_links SET url='mailto:support@accesslobby.com' WHERE document='terms'"), (error: any) => error.code === '23514');
  } finally { await f.close(); }
});

test('the default pages are on our own website, and the draft flags match docs/legal', () => {
  assert.equal(ownLegalPage('privacy', 'https://accesslobby.com'), 'https://accesslobby.com/legal/privacy');
  for (const local of [undefined, '', 'http://localhost:3000']) assert.equal(ownLegalPage('terms', local as string), null);
  const { WEB_BASE_URL } = process.env;
  process.env.WEB_BASE_URL = 'https://accesslobby.com';
  try {
    assert.deepEqual(resolvedLegalLinks({}).terms, { url: 'https://accesslobby.com/legal/terms', anchorText: 'Terms of service', source: 'default' });
  } finally { if (WEB_BASE_URL === undefined) delete process.env.WEB_BASE_URL; else process.env.WEB_BASE_URL = WEB_BASE_URL; }
  const draft = (file: string) => readFileSync(new URL(`../../../docs/legal/${file}.md`, import.meta.url), 'utf8').includes('DRAFT — NOT YET IN FORCE');
  assert.deepEqual(legalTextIsDraft, { privacy: draft('privacy-notice'), terms: draft('terms-of-service') });
});
