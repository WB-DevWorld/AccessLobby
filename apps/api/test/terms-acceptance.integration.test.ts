import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AccountExportStore } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { legalLinkDefaults, legalTextIsDraft, LegalLinksStore } from '../src/legal-links.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { TermsAcceptanceStore, TermsVersionsStore, termsVersionName } from '../src/terms-acceptance.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refused = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const privacy = 'https://legal.accesslobby.com/privacy', terms = 'https://legal.accesslobby.com/terms';

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const actor = { issuer: 'https://terms.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
  const person = await new PostgresIdentityStore(pool).resolve(actor), operator = randomUUID(), reader = randomUUID();
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[operator, reader]]);
  await manageOperatorRole(pool, operator, 'grant', 'application_operator', 'terms-operator-fixture');
  await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'terms-reader-fixture');
  const operators = new OperatorStore(pool), links = new LegalLinksStore(pool, operators), versions = new TermsVersionsStore(pool, operators);
  const host = async (termsUrl: string | null = terms, privacyUrl: string | null = privacy) => links.update(operator, { privacy: { url: privacyUrl, anchorText: null },
    terms: { url: termsUrl, anchorText: null }, expectedVersion: (await links.detail(operator)).version, reference: 'ticket:links' });
  const publish = (version: string, previous: string | null, over: Record<string, unknown> = {}, who = operator) =>
    versions.publish(who, { version, previous, changes: `What is new in version ${version}.`, reference: 'ticket:terms', ...over });
  return { pool, close, actor, person, operator, reader, versions, host, publish, store: new TermsAcceptanceStore(pool) };
}

test('a version name is short and plain', () => {
  for (const good of ['1.0', '2027-01-15', 'v2']) assert.equal(termsVersionName(good), true);
  for (const bad of ['', '.1', 'a b', '1/2', 'x'.repeat(41), '1\n', 1, null]) assert.equal(termsVersionName(bad), false);
});

test('nobody is asked for anything until reviewed pages are hosted and a version is published', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.store.status(f.person.id, f.actor), { contract: 'accesslobby.terms-acceptance.v0.1', current: null, acceptedAt: null, accepted: [] });
    await assert.rejects(f.store.accept(f.person.id, f.actor, { version: '1.0', accept: true }), refused(404, 'terms_version_not_found'));
    const draft = (name: 'privacy' | 'terms') => legalLinkDefaults[name].url;
    for (const [termsUrl, privacyUrl] of [[null, null], [terms, null], [null, privacy], [draft('terms'), privacy], [terms, draft('privacy').toLowerCase().replace('wb-devworld', 'WB-Devworld')]] as const) {
      await f.host(termsUrl, privacyUrl);
      assert.equal((await f.versions.list(f.operator)).pagesReady, false);
      await assert.rejects(f.publish('1.0', null), refused(409, 'legal_pages_not_hosted'));
    }
    // Our own pages show the text of docs/legal, so they count only once that text is no longer a draft.
    const { WEB_BASE_URL } = process.env;
    process.env.WEB_BASE_URL = 'https://accesslobby.com';
    try {
      for (const own of [null, 'https://accesslobby.com/legal/terms', 'https://accesslobby.com/legal/terms/?v=1#top']) {
        await f.host(own, privacy);
        assert.equal((await f.versions.list(f.operator)).pagesReady, false);
        await assert.rejects(f.publish('1.0', null), refused(409, 'legal_pages_not_hosted'));
      }
      legalTextIsDraft.terms = false;
      assert.equal((await f.versions.list(f.operator)).pagesReady, true);
      await f.host(null, privacy);
      assert.equal((await f.versions.list(f.operator)).pagesReady, true);
    } finally {
      legalTextIsDraft.terms = true;
      if (WEB_BASE_URL === undefined) delete process.env.WEB_BASE_URL; else process.env.WEB_BASE_URL = WEB_BASE_URL;
    }
    await f.host();
    assert.equal((await f.versions.list(f.reader)).pagesReady, true); assert.equal((await f.versions.list(f.reader)).canManage, false);
    await assert.rejects(f.publish('1.0', null, {}, f.reader), refused(403, 'operator_access_denied'));
    await assert.rejects(f.versions.list(f.person.id), refused(403, 'operator_access_denied'));
    for (const over of [{ changes: 'short' }, { changes: 'Hidden \u202E direction' }, { version: 'a b' }, { previous: 7 }, { reference: 'free text' }, { extra: 1 }]) {
      await assert.rejects(f.publish('1.0', null, over), refused(400, 'invalid_terms_version'));
    }
    assert.equal((await f.pool.query('SELECT 1 FROM terms_versions')).rowCount, 0);
  } finally { await f.close(); }
});

test('each person’s answer is kept for the exact version they saw', async () => {
  const f = await fixture();
  try {
    await f.host();
    const first = await f.publish('1.0', null);
    assert.equal(first.changed, true); assert.equal((await f.publish('1.0', null)).changed, false, 'an exact repeat changes nothing');
    assert.equal((await f.store.status(f.person.id, f.actor)).acceptedAt, null);
    for (const bad of [null, {}, { version: '1.0' }, { version: '1.0', accept: 'yes' }, { version: '1.0', accept: false }, { version: '1.0', accept: true, more: 1 }]) {
      await assert.rejects(f.store.accept(f.person.id, f.actor, bad), refused(400, 'invalid_terms_acceptance'));
    }
    const other = { ...f.actor, client: 'matlao-web' };
    await assert.rejects(f.store.accept(f.person.id, other, { version: '1.0', accept: true }), refused(401, 'account_session_unauthorized'));
    const accepted = await f.store.accept(f.person.id, f.actor, { version: '1.0', accept: true });
    assert.equal(accepted.changed, true); assert.ok(accepted.acceptedAt);
    const again = await f.store.accept(f.person.id, f.actor, { version: '1.0', accept: true });
    assert.equal(again.changed, false); assert.equal(again.acceptedAt, accepted.acceptedAt, 'the first answer keeps its date');

    // A newer version, on a new page: the earlier answer stays, and does not count for it.
    await f.host('https://legal.accesslobby.com/terms-2');
    await assert.rejects(f.publish('2.0', null), refused(409, 'stale_terms_version'));
    assert.equal((await f.publish('2.0', '1.0')).versions[0]!.termsUrl, 'https://legal.accesslobby.com/terms-2');
    await assert.rejects(f.publish('1.0', '2.0'), refused(409, 'terms_version_exists'));
    const asked = await f.store.status(f.person.id, f.actor);
    assert.equal(asked.current!.version, '2.0'); assert.equal(asked.acceptedAt, null);
    assert.deepEqual(asked.accepted.map(item => [item.version, item.termsUrl]), [['1.0', terms]]);
    await assert.rejects(f.store.accept(f.person.id, f.actor, { version: '1.0', accept: true }), refused(409, 'terms_version_changed'));
    await f.store.accept(f.person.id, f.actor, { version: '2.0', accept: true });

    assert.deepEqual((await f.versions.list(f.operator)).versions.map(item => [item.version, item.people]), [['2.0', 1], ['1.0', 1]]);
    const exported = await new AccountExportStore(f.pool).export(f.person.id, f.actor);
    assert.deepEqual(exported.termsAccepted.map(item => [item.version, item.privacyPage]), [['1.0', privacy], ['2.0', privacy]]);
    assert.deepEqual((await f.pool.query("SELECT target_id FROM operator_audit_events WHERE action='platform.terms_version_published' ORDER BY id")).rows.map(row => row.target_id), ['1.0', '2.0']);
    for (const table of ['terms_versions', 'person_terms_acceptances']) {
      await assert.rejects(f.pool.query(`UPDATE ${table} SET version=version`), /append-only/);
      await assert.rejects(f.pool.query(`DELETE FROM ${table}`), /append-only|permission denied/);
      await assert.rejects(f.pool.query(`TRUNCATE ${table} CASCADE`), /append-only/);
    }
  } finally { await f.close(); }
});

test('two operators cannot publish over each other, and an answer never lands on a version that was not shown', async () => {
  const f = await fixture();
  try {
    await f.host(); await f.publish('1.0', null);
    const results = await Promise.allSettled([f.publish('2.0', '1.0'), f.publish('2.1', '1.0'), f.store.accept(f.person.id, f.actor, { version: '1.0', accept: true })]);
    assert.equal(results.slice(0, 2).filter(item => item.status === 'fulfilled').length, 1);
    assert.equal((await f.pool.query('SELECT 1 FROM terms_versions')).rowCount, 2);
    const status = await f.store.status(f.person.id, f.actor);
    assert.equal(status.accepted.every(item => item.version === '1.0'), true); assert.equal(status.acceptedAt, null);
  } finally { await f.close(); }
});
