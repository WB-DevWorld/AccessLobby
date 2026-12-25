import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { ApplicationDirectoryStore } from '../src/application-directory.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { countedDaysKept, DirectoryVisibility, readDirectoryVisibility, type DirectorySubject } from '../src/directory-visibility.js';
import { OrganizationDirectoryStore } from '../src/organization-directory.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const day = 86_400_000;
const shown = (browsed: number | null, found: number | null, opened: number | null) => ({ browsed: { value: browsed }, found: { value: found }, opened: { value: opened } });
async function report(pool: Pool, kind: DirectorySubject, id: string) {
  const db = await pool.connect();
  try { return await readDirectoryVisibility(db, kind, id); } finally { db.release(); }
}
const stored = async (pool: Pool) => (await pool.query<{ kind: string; subject_id: string; browsed: number; found: number; opened: number }>(
  'SELECT kind,subject_id,browsed::int,found::int,opened::int FROM directory_daily_counts ORDER BY kind,subject_id,day')).rows;

test('counts are added up for each day, reported for two periods and then removed', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const id = randomUUID(), other = randomUUID();
    let at = Date.now();
    const views = new DirectoryVisibility(pool, () => new Date(at));
    const add = async (daysAgo: number, times: number) => {
      at = Date.now() - daysAgo * day;
      for (let index = 0; index < times; index++) views.count('app', 'browsed', [id]);
      await views.flush();
    };
    assert.deepEqual(await report(pool, 'app', id), { periodDays: 28, minimum: 5, since: null, current: shown(0, 0, 0), previous: null });

    await add(28, 7);
    await add(27, 5);
    await add(0, 3);
    await add(0, 2);
    at = Date.now(); views.count('app', 'opened', [id]); views.count('organization', 'browsed', [id]); views.count('app', 'found', [other]);
    await Promise.all([views.flush(), views.flush()]);
    // The earlier period was only partly counted, so it is not reported as if it were whole.
    const partly = await report(pool, 'app', id);
    assert.deepEqual([partly.current, partly.previous], [shown(10, 0, null), null]);
    assert.equal(partly.since, new Date(Date.now() - 28 * day).toISOString().slice(0, 10));

    await add(56, 40);
    assert.equal((await report(pool, 'app', id)).previous?.browsed.value, 7, 'a day before both periods is not reported');
    assert.deepEqual((await report(pool, 'organization', id)).current, shown(null, 0, 0));

    // Days older than the margin go with a later write.
    await pool.query('INSERT INTO directory_daily_counts(kind,subject_id,day,opened) VALUES($1,$2,$3::date,9)', ['app', other, new Date(Date.now() - (countedDaysKept + 1) * day)]);
    await add(0, 1);
    assert.equal((await pool.query('SELECT 1 FROM directory_daily_counts WHERE opened=9')).rowCount, 0);
  } finally { await close(); }
});

test('a count that could not be saved is kept for the next attempt', async context => {
  context.mock.method(console, 'warn', () => {});
  let fail = true; const writes: unknown[][] = [];
  const pool = { query: async (_sql: string, values: unknown[]) => { if (fail) throw new Error('down'); writes.push(values); } } as unknown as Pool;
  const views = new DirectoryVisibility(pool), id = randomUUID();
  views.count('app', 'opened', [id]);
  await views.flush();
  views.count('app', 'opened', [id]); fail = false;
  await views.flush(); await views.flush();
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0]![1], writes[0]![5]], [[id], [2]]);
});

test('a page view counts only what the page showed, and never who looked or what they searched for', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), organizations = new OrganizationStore(pool);
  const directory = new OrganizationDirectoryStore(pool, organizations), apps = new ApplicationDirectoryStore(pool), views = new DirectoryVisibility(pool);
  try {
    const personId = randomUUID(), now = Math.floor(Date.now() / 1000);
    const actor: AuthenticatedSubject = { issuer: 'https://views.invalid', subject: personId, client: 'accesslobby-web', sid: `sid-${personId}`, issuedAt: now - 1, expiresAt: now + 600 };
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [personId]);
    await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://views.invalid',$2,$1)", [personId, personId]);
    const org = await organizations.create(personId, 'Mensah Kitchens', actor);
    assert.equal((await directory.detail(personId, org.id, actor)).visibility, null, 'nothing to report before there is a listing');
    const publicId = (await directory.change(personId, org.id, { description: 'We cook lunch for offices.', listed: true, expectedVersion: '0' }, actor)).listing.publicId!;
    const app = async (name: string, listed: boolean) => {
      const id = randomUUID(), clientId = `views-${id.slice(0, 8)}`;
      await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
          activated_at,origin_verified_at,origin_verified_host)
        VALUES($1,$2,$3,$4,$5,$6,$7,'discoverable','authenticated_open','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
      [id, clientId, name, personId, org.id, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`]);
      await pool.query('INSERT INTO application_directory_entries(application_id,description,listed,changed_by) VALUES($1,$2,$3,$4)', [id, `${name} takes orders.`, listed, personId]);
      return { id, clientId };
    };
    const lunch = await app('Lunch finder', true), hidden = await app('Hidden lunch', false);

    // Without a page view, nothing is counted.
    await directory.search({}); await directory.published(publicId); await apps.publishedApplication(lunch.clientId);
    await views.flush();
    assert.deepEqual(await stored(pool), []);

    await directory.search({}, false, views);
    await directory.search({ q: 'lunch' }, false, views);
    await directory.search({ q: 'finder', kind: 'apps' }, true, views);
    await directory.published(publicId, false, views);
    await apps.publishedApplication(lunch.clientId, false, views);
    await assert.rejects(apps.publishedApplication(hidden.clientId, false, views));
    await assert.rejects(directory.published(randomUUID(), false, views));
    await views.flush();
    assert.deepEqual(await stored(pool), [
      { kind: 'app', subject_id: lunch.id, browsed: 2, found: 2, opened: 1 },
      { kind: 'organization', subject_id: publicId, browsed: 1, found: 1, opened: 1 }]);
    const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='directory_daily_counts' ORDER BY 1")).rows;
    assert.deepEqual(columns.map(row => row.column_name), ['browsed', 'day', 'found', 'kind', 'opened', 'subject_id']);
    assert.deepEqual((await directory.detail(personId, org.id, actor)).visibility?.current, shown(null, null, null));
  } finally { await close(); }
});
