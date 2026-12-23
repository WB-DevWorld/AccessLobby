import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import type { Pool } from 'pg';
import { ApplicationDirectoryStore } from '../src/application-directory.js';
import { ApplicationError } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { AiSpending } from '../src/ai-spending.js';
import { tick } from '../src/description-service.js';
import { DescriptionQueue, longDescriptionText } from '../src/long-descriptions.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;
const description = 'Order lunch from places near you.';
const text = 'Lunch finder shows kitchens nearby. People choose a dish and a delivery time.\n\nIt takes orders until noon.';
const written = { body: text, model: 'test-model', sources: [{ url: 'https://lunch.example.org/', title: 'Lunch' }], evidence: [{ text: 'x', url: 'y', quote: 'z' }] };
const never = async () => assert.fail('the AI must not be asked');

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `long-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://directory.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://directory.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function app(pool: Pool, owner: string, name = 'Lunch finder') {
  const id = randomUUID(), clientId = `long-${id.slice(0, 8)}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,'discoverable','authenticated_open','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`]);
  return { id, clientId };
}

test('long text keeps its paragraphs and nothing else', () => {
  assert.equal(longDescriptionText('  First  paragraph of the text,\r\nstill the first.\r\n \r\n\r\nSecond\tparagraph. '), 'First paragraph of the text, still the first.\n\nSecond paragraph.');
  assert.equal(longDescriptionText(' \n\n '), null);
  for (const bad of ['Too short.', 'x'.repeat(4001), `Reversed \u202e${'x'.repeat(50)}`, `Null \0${'x'.repeat(50)}`, 7]) assert.throws(() => longDescriptionText(bad), refused(400, 'invalid_long_description'));
});

test('AI text is published with its label until the owner accepts or edits it, and the record stays', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool, true), queue = new DescriptionQueue(pool);
  try {
    const owner = await person(pool), stranger = await person(pool);
    const save = (id: string, body: object, who = owner) => directory.changeLongDescription(who.id, id, body, who.actor);
    const list = (id: string) => directory.change(owner.id, id, { description, listed: true, expectedVersion: '0' }, owner.actor);
    const shown = async (clientId: string) => (await directory.publishedApplication(clientId)).application.longDescription;
    const lunch = await app(pool, owner.id);

    // An unlisted app is neither shown nor researched.
    await assert.rejects(directory.publishedApplication(lunch.clientId), refused(404, 'application_not_found'));
    assert.equal(await queue.claim(), null);
    assert.equal((await directory.detail(owner.id, lunch.id, owner.actor)).longDescription.waiting, false);

    assert.equal((await list(lunch.id)).longDescription.waiting, true);
    assert.equal((await new ApplicationDirectoryStore(pool).detail(owner.id, lunch.id, owner.actor)).longDescription.waiting, false, 'no AI text is announced where no writer runs');
    assert.equal(await shown(lunch.clientId), null, 'the page works on the short description alone');
    const lease = (await queue.claim())!;
    assert.deepEqual({ ...lease, lease: '' }, { appId: lunch.id, lease: '', name: 'Lunch finder', description, website: `https://${lunch.clientId}.example.org/` });
    assert.equal(await queue.claim(), null, 'one writer at a time');
    assert.equal(await queue.finish({ ...lease, lease: randomUUID() }, written), false, 'only the holder may publish');
    assert.equal(await queue.finish(lease, written), true);
    assert.deepEqual(await shown(lunch.clientId), { text, writtenByAi: true, sources: written.sources });

    // Only the owner, once, on the text they read.
    await assert.rejects(save(lunch.id, { action: 'accept', expectedVersion: '1' }, stranger), refused(404, 'application_not_found'));
    await assert.rejects(save(lunch.id, { action: 'accept', expectedVersion: '0' }), refused(409, 'stale_long_description'));
    for (const bad of [{ action: 'accept' }, { action: 'accept', text, expectedVersion: '1' }, { action: 'publish', expectedVersion: '1' }, { action: 'save', expectedVersion: '1' }]) {
      await assert.rejects(save(lunch.id, bad), refused(400, 'invalid_long_description_change'));
    }
    const accepted = await save(lunch.id, { action: 'accept', expectedVersion: '1' });
    assert.deepEqual([accepted.changed, accepted.longDescription.origin, accepted.longDescription.version], [true, 'accepted', '2']);
    assert.equal((await save(lunch.id, { action: 'accept', expectedVersion: '1' })).changed, false, 'same request sent twice');
    assert.deepEqual(await shown(lunch.clientId), { text, writtenByAi: false, sources: written.sources });

    const own = 'We cook lunch for offices, and you can order from any phone before noon.';
    assert.equal((await save(lunch.id, { action: 'save', text: own, expectedVersion: '2' })).longDescription.origin, 'owner');
    assert.deepEqual(await shown(lunch.clientId), { text: own, writtenByAi: false, sources: [] }, 'the AI’s sources do not vouch for the owner’s words');
    await save(lunch.id, { action: 'save', text: '', expectedVersion: '3' });
    assert.equal(await shown(lunch.clientId), null);

    const history = (await pool.query('SELECT action,actor_person_id,model,body FROM application_description_history WHERE application_id=$1 ORDER BY occurred_at', [lunch.id])).rows;
    assert.deepEqual(history.map(row => [row.action, row.actor_person_id, row.model, row.body]), [['started', null, null, null], ['written_by_ai', null, 'test-model', text],
      ['accepted', owner.id, null, text], ['edited', owner.id, null, own], ['removed', owner.id, null, null]]);
    await assert.rejects(pool.query('UPDATE application_description_history SET body=NULL'), /append-only/);
    await assert.rejects(pool.query('DELETE FROM application_description_history'), /append-only|permission denied/);

    // A removed text stays removed when the app is listed again.
    await directory.change(owner.id, lunch.id, { description, listed: false, expectedVersion: '1' }, owner.actor);
    assert.equal((await directory.change(owner.id, lunch.id, { description, listed: true, expectedVersion: '2' }, owner.actor)).longDescription.waiting, false);
    assert.equal(await queue.claim(), null);

    // Saving the AI's words unchanged accepts them.
    const second = await app(pool, owner.id, 'Second app'); await list(second.id);
    await queue.finish((await queue.claim())!, written);
    assert.equal((await save(second.id, { action: 'save', text: text.replace('\n\n', '\r\n\r\n'), expectedVersion: '1' })).longDescription.origin, 'accepted');
  } finally { await close(); }
});

test('the AI never overwrites the owner, or publishes an app that stopped being public', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool, true), queue = new DescriptionQueue(pool);
  try {
    const owner = await person(pool), list = (id: string, version = '0') => directory.change(owner.id, id, { description, listed: true, expectedVersion: version }, owner.actor);
    const first = await app(pool, owner.id); await list(first.id);
    const lease = (await queue.claim())!, own = 'The owner wrote this while the AI was still reading pages.';
    await directory.changeLongDescription(owner.id, first.id, { action: 'save', text: own, expectedVersion: '0' }, owner.actor);
    assert.equal(await queue.finish(lease, written), false);
    assert.equal((await directory.publishedApplication(first.clientId)).application.longDescription?.text, own);

    const second = await app(pool, owner.id, 'Second app'); await list(second.id);
    const held = (await queue.claim())!;
    await pool.query("UPDATE applications SET visibility='hidden' WHERE id=$1", [second.id]);
    assert.equal(await queue.finish(held, written), false);
    assert.equal((await pool.query('SELECT 1 FROM application_long_descriptions WHERE application_id=$1', [second.id])).rowCount, 0);
    assert.equal(await queue.claim(), null, 'a hidden app waits');
    await assert.rejects(directory.publishedApplication(second.clientId), refused(404, 'application_not_found'));
    await pool.query("UPDATE applications SET visibility='discoverable' WHERE id=$1", [second.id]);
    await list(second.id, '2');
    assert.equal((await queue.claim())?.appId, second.id);
  } finally { await close(); }
});

test('the writer respects its key, its daily limit and its three attempts', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool, true), queue = new DescriptionQueue(pool), spending = new AiSpending(pool);
  const job = async (id: string) => (await pool.query('SELECT status,attempts FROM application_description_jobs WHERE application_id=$1', [id])).rows[0];
  const again = () => pool.query('UPDATE application_description_jobs SET not_before=now()');
  try {
    const owner = await person(pool), lunch = await app(pool, owner.id);
    await directory.change(owner.id, lunch.id, { description, listed: true, expectedVersion: '0' }, owner.actor);
    assert.deepEqual(await tick(queue, null, 10, spending), { state: 'not_set_up' });
    assert.deepEqual(await tick(queue, never, 0, spending), { state: 'limited' });
    assert.deepEqual(await job(lunch.id), { status: 'queued', attempts: 0 });

    const broken = async () => { throw new Anthropic.AuthenticationError(401, {}, 'secret detail', new Headers()); };
    assert.deepEqual(await tick(queue, broken, 10, spending), { state: 'failed', appId: lunch.id, reason: 'provider_refused_key' });
    assert.deepEqual(await job(lunch.id), { status: 'queued', attempts: 0 }, 'a bad key is not the app’s fault');
    assert.deepEqual(await tick(queue, never, 10, spending), { state: 'idle' }, 'and is not tried again at once');

    const cut = async () => ({ stop_reason: 'max_tokens', content: [], usage: {} }) as never;
    for (const status of ['queued', 'queued', 'failed']) { await again(); await tick(queue, cut, 10, spending); assert.equal((await job(lunch.id)).status, status); }
    await again(); assert.deepEqual(await tick(queue, never, 10, spending), { state: 'idle' });
    assert.deepEqual(await tick(queue, never, 4, spending), { state: 'limited' }, 'failed attempts count');
  } finally { await close(); }
});
