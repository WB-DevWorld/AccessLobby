import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { applicationCategories } from '../src/application-categories.js';
import { ApplicationDirectoryStore } from '../src/application-directory.js';
import { ApplicationPictureStore } from '../src/application-picture-store.js';
import { applicationPicture, maximumPictureBytes } from '../src/application-pictures.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { DirectoryVisibility } from '../src/directory-visibility.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationDirectoryStore } from '../src/organization-directory.js';
import { OrganizationStore } from '../src/organizations.js';
import { PlatformDirectoryStore } from '../src/platform-directory.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: any) => error?.status === status && error?.code === code;
const uint = (value: number, bytes: 2 | 4) => { const out = Buffer.alloc(bytes); if (bytes === 2) out.writeUInt16BE(value); else out.writeUInt32BE(value); return out; };

const chunk = (name: string, body: Buffer = Buffer.alloc(0)) => Buffer.concat([uint(body.length, 4), Buffer.from(name), body, Buffer.alloc(4)]);
const header = (width: number, height: number) => chunk('IHDR', Buffer.concat([uint(width, 4), uint(height, 4), Buffer.from([8, 2, 0, 0, 0])]));
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const png = (width = 640, height = 400, extra: Buffer[] = [], seed = 1) =>
  Buffer.concat([signature, header(width, height), ...extra, chunk('IDAT', Buffer.alloc(40, seed)), chunk('IEND')]);

const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), uint(body.length + 2, 2), body]);
const exif = (turn: number, little = false) => {
  const tiff = Buffer.alloc(26); tiff.write(little ? 'II' : 'MM', 'latin1');
  const short = (value: number, at: number) => little ? tiff.writeUInt16LE(value, at) : tiff.writeUInt16BE(value, at);
  short(42, 2); if (little) tiff.writeUInt32LE(8, 4); else tiff.writeUInt32BE(8, 4);
  short(1, 8); short(0x0112, 10); short(3, 12); short(1, little ? 14 : 16); short(turn, 18);
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0GPS-5.6037'.slice(0, 6), 'latin1'), tiff, Buffer.from('GPS-5.6037')]));
};
const frame = (width: number, height: number, marker = 0xc0) => segment(marker, Buffer.concat([Buffer.from([8]), uint(height, 2), uint(width, 2), Buffer.from([1, 1, 0x11, 0])]));
const scan = Buffer.concat([segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd0, 4, 5])]);
const jpeg = (parts: Buffer[]) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, Buffer.from([0xff, 0xd9])]);
const jfif = segment(0xe0, Buffer.from('JFIF\0\x01\x02\0\0\x01\0\x01\0\0', 'latin1')), quantization = segment(0xdb, Buffer.alloc(65, 1));
const base64 = (file: Buffer) => file.toString('base64');

test('a picture keeps only what draws it, so hidden details never become public', () => {
  const secret = [chunk('tEXt', Buffer.from('Author\0Ama')), chunk('eXIf', Buffer.from('GPS-5.6037')), chunk('sRGB', Buffer.from([0]))];
  const cleaned = applicationPicture(base64(Buffer.concat([png(640, 400, secret), Buffer.from('<script>after</script>')])));
  assert.deepEqual([cleaned.type, cleaned.width, cleaned.height], ['image/png', 640, 400]);
  assert.deepEqual(cleaned.image, png(640, 400, [chunk('sRGB', Buffer.from([0]))]));

  const icc = segment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01profile', 'latin1')), thumbnail = segment(0xe2, Buffer.from('MPF\0other picture', 'latin1'));
  const photo = applicationPicture(base64(Buffer.concat([jpeg([jfif, exif(1), icc, thumbnail, segment(0xfe, Buffer.from('Ama took this')), quantization, frame(1080, 720, 0xc2), scan, quantization, scan]),
    Buffer.from('second picture with a place in it')])));
  assert.deepEqual([photo.type, photo.width, photo.height], ['image/jpeg', 1080, 720]);
  assert.deepEqual(photo.image, jpeg([jfif, icc, quantization, frame(1080, 720, 0xc2), scan, quantization, scan]));
});

test('anything that is not a still PNG or JPEG of a sensible size is refused', () => {
  const invalid = refused(400, 'invalid_application_picture'), size = refused(400, 'invalid_application_picture_size');
  for (const value of [null, 5, '', 'not base64!', base64(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(80)}</svg>`)), base64(Buffer.alloc(200, 7)),
    base64(png().subarray(0, 70)), base64(Buffer.concat([signature, chunk('IDAT', Buffer.alloc(40)), header(640, 400), chunk('IEND')])),
    base64(Buffer.concat([signature, header(640, 400), chunk('tRNS', Buffer.alloc(40)), chunk('IEND')])),
    base64(jpeg([jfif, quantization, scan])), base64(jpeg([jfif, quantization, frame(640, 400)])), base64(jpeg([quantization, frame(640, 400, 0xc9), scan])),
    base64(jpeg([quantization, frame(640, 400), scan]).subarray(0, -2)), base64(Buffer.concat([png(), Buffer.alloc(maximumPictureBytes)]))]) {
    assert.throws(() => applicationPicture(value), invalid, String(value).slice(0, 40));
  }
  for (const [width, height] of [[319, 400], [640, 319], [2049, 1200], [1200, 390]]) assert.throws(() => applicationPicture(base64(png(width, height))), size);
  for (const little of [true, false]) {
    assert.throws(() => applicationPicture(base64(jpeg([exif(6, little), quantization, frame(640, 400), scan]))), refused(400, 'application_picture_turned'));
    assert.equal(applicationPicture(base64(jpeg([exif(1, little), quantization, frame(640, 400), scan]))).width, 640);
  }
});

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `pictures-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://directory.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://directory.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function openApp(pool: Pool, owner: string, name: string, listed: string | null | false, organization: string | null = null) {
  const id = randomUUID(), clientId = `pic-${id.slice(0, 8)}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,$7,'discoverable','authenticated_open','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, organization, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`]);
  if (listed !== false) await pool.query("INSERT INTO application_directory_entries(application_id,description,category,listed,changed_by) VALUES($1,'Words about this sample app.',$2,true,$3)", [id, listed, owner]);
  return { id, clientId };
}

test('an owner adds pictures, the public sees them only with the app, and an operator can take them down', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool), operators = new OperatorStore(pool);
  const pictures = new ApplicationPictureStore(pool, operators);
  try {
    const owner = await person(pool), stranger = await person(pool), reader = await person(pool), operator = await person(pool);
    await manageOperatorRole(pool, { command: 'grant', personId: operator.id, role: 'application_operator', reference: 'ops:pictures', expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    await manageOperatorRole(pool, { command: 'grant', personId: reader.id, role: 'support_viewer', reference: 'ops:pictures-reader', expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    const app = await openApp(pool, owner.id, 'Lunch', false), other = await openApp(pool, stranger.id, 'Other', null);
    const add = (seed: number, description = `Picture number ${seed} of the app`, who = owner) =>
      directory.addPicture(who.id, app.id, { image: base64(png(640, 400, [], seed)), description }, who.actor);

    const first = await add(1);
    assert.deepEqual([first.changed, first.pictures.limit, first.pictures.blocked, first.pictures.items.length], [true, 4, false, 1]);
    const id = first.pictures.items[0]!.id;
    assert.deepEqual(first.pictures.items, [{ id, description: 'Picture number 1 of the app', width: 640, height: 400 }]);
    assert.equal((await add(1)).changed, false, 'the same picture sent twice is kept once');
    await assert.rejects(add(2, 'Picture number two', stranger), refused(404, 'application_not_found'));
    for (const text of ['', 'short', 5]) await assert.rejects(add(2, text as string), refused(400, 'invalid_application_picture_description'));
    await assert.rejects(directory.addPicture(owner.id, app.id, { image: base64(png()) }, owner.actor), refused(400, 'invalid_application_picture'));

    // Only its owner sees it until the app is listed.
    assert.deepEqual((await directory.pictureFile(owner.id, app.id, id, owner.actor)), { type: 'image/png', image: png() });
    await assert.rejects(directory.pictureFile(stranger.id, app.id, id, stranger.actor), refused(404, 'application_not_found'));
    await assert.rejects(directory.pictureFile(stranger.id, other.id, id, stranger.actor), refused(404, 'application_picture_not_found'));
    const hidden = async (reason: string) => { for (const signedIn of [false, true]) await assert.rejects(pictures.published(id, signedIn), refused(404, 'application_picture_not_found'), reason); };
    await hidden('not listed');
    await directory.change(owner.id, app.id, { description: 'Order lunch from places near you.', listed: true, expectedVersion: '0' }, owner.actor);
    assert.deepEqual(await pictures.published(id), { type: 'image/png', image: png() });
    assert.deepEqual((await directory.publishedApplication(app.clientId)).application.pictures, first.pictures.items);
    for (const value of ['x', randomUUID(), null]) await assert.rejects(pictures.published(value), refused(404, 'application_picture_not_found'));

    // Two at once at the limit: one is refused, and there are never five.
    await add(2); await add(3);
    const race = await Promise.allSettled([add(4), add(5)]);
    assert.deepEqual(race.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    await assert.rejects(add(6), refused(409, 'application_pictures_full'));
    assert.equal((await pool.query('SELECT 1 FROM application_pictures')).rowCount, 4);

    // An operator with the right role takes them down, and the owner cannot put one back.
    const decide = (blocked: unknown, who = operator, extra = {}) => pictures.decide(who.id, app.id, { blocked, reference: 'case:pictures-1', ...extra }, who.actor);
    await assert.rejects(decide(true, owner), refused(403, 'operator_access_denied'));
    await assert.rejects(decide(true, reader), refused(403, 'operator_access_denied'));
    await assert.rejects(decide('yes'), refused(400, 'invalid_application_picture_decision'));
    await assert.rejects(decide(true, operator, { extra: 1 }), refused(400, 'invalid_application_picture_decision'));
    assert.deepEqual([(await pictures.inspect(reader.id, app.id, reader.actor)).canChange, (await pictures.inspect(operator.id, app.id, operator.actor)).canChange], [false, true]);
    assert.equal((await pictures.inspectFile(reader.id, app.id, id, reader.actor)).type, 'image/png');
    await assert.rejects(pictures.inspect(owner.id, app.id, owner.actor), refused(403, 'operator_access_denied'));
    assert.deepEqual([(await decide(true)).changed, (await decide(true)).changed], [true, false]);
    await hidden('taken down');
    assert.deepEqual((await directory.publishedApplication(app.clientId)).application.pictures, []);
    await assert.rejects(add(6), refused(409, 'application_pictures_blocked'));
    const removed = await directory.removePicture(owner.id, app.id, id, owner.actor);
    assert.deepEqual([removed.changed, removed.pictures.blocked, removed.pictures.items.length], [true, true, 3]);
    assert.equal((await directory.removePicture(owner.id, app.id, id, owner.actor)).changed, false);
    assert.equal((await decide(false)).blocked, false);
    assert.equal((await directory.publishedApplication(app.clientId)).application.pictures.length, 3);
    assert.deepEqual((await pool.query("SELECT action,reference FROM operator_audit_events WHERE action LIKE 'application.pictures%' ORDER BY id")).rows,
      [{ action: 'application.pictures_blocked', reference: 'case:pictures-1' }, { action: 'application.pictures_allowed', reference: 'case:pictures-1' }]);

    // A directory kept for signed-in people keeps its pictures for them too.
    const kept = removed.pictures.items[0]!.id;
    const now = Math.floor(Date.now() / 1000), setting = new PlatformDirectoryStore(pool, operators);
    const current = await setting.detail(operator.id, operator.actor);
    await pool.query("INSERT INTO platform_directory_setting(singleton,open_to_everyone,version,reference,changed_by) VALUES(true,false,1,'case:closed',$1)", [operator.id]);
    assert.ok(current && now);
    await assert.rejects(pictures.published(kept), refused(403, 'directory_sign_in_required'));
    assert.equal((await pictures.published(kept, true)).type, 'image/png');
  } finally { await close(); }
});

test('a category is one of a fixed list, can be searched, and relates apps to each other', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), organizations = new OrganizationStore(pool), visibility = new DirectoryVisibility(pool);
  const apps = new ApplicationDirectoryStore(pool), directory = new OrganizationDirectoryStore(pool, organizations);
  try {
    const owner = await person(pool), org = await organizations.create(owner.id, 'Kitchen', owner.actor);
    const app = await openApp(pool, owner.id, 'Lunch', false, org.id);
    const change = (body: object) => apps.change(owner.id, app.id, { description: 'Order lunch from places near you.', listed: true, ...body }, owner.actor);
    for (const category of ['cooking', 'constructor', '', 5]) await assert.rejects(change({ category, expectedVersion: '0' }), refused(400, 'invalid_application_listing'));
    assert.equal((await change({ category: 'food', expectedVersion: '0' })).listing.category, 'food');
    assert.equal((await change({ expectedVersion: '1' })).changed, false, 'a form without the field leaves it alone');
    assert.equal((await change({ description: 'Order lunch from kitchens near you.', expectedVersion: '1' })).listing.category, 'food');

    const meals = await openApp(pool, owner.id, 'Meals', 'food'), books = await openApp(pool, owner.id, 'Books', 'business', org.id);
    const misc = await openApp(pool, owner.id, 'Misc', 'other'), odd = await openApp(pool, owner.id, 'Odd', 'other');
    await openApp(pool, owner.id, 'Plain', null);
    const found = async (query: object) => (await directory.search(query)).applications!.items.map(row => row.name);
    assert.deepEqual(await found({ kind: 'apps', category: 'food' }), ['Lunch', 'Meals']);
    assert.deepEqual(await found({ q: 'food drink' }), ['Lunch', 'Meals'], 'found by the words people read');
    assert.deepEqual(await found({ kind: 'apps', category: 'food', q: 'kitchens' }), ['Lunch']);
    for (const query of [{ category: 'food' }, { kind: 'organizations', category: 'food' }, { kind: 'apps', category: 'cooking' }]) {
      await assert.rejects(directory.search(query), refused(400, 'invalid_directory_query'));
    }

    const related = async (clientId: string) => (await apps.publishedApplication(clientId)).application.related.map(row => row.name);
    assert.deepEqual(await related(app.clientId), ['Meals'], 'the shared organization is not listed, so it is not given away');
    await directory.change(owner.id, org.id, { description: 'We cook lunch for offices.', listed: true, expectedVersion: '0' }, owner.actor);
    assert.deepEqual(await related(app.clientId), ['Meals', 'Books'], 'the same category first, then the same organization');
    assert.deepEqual(await related(misc.clientId), [], 'two apps that are something else have nothing in common');
    await pool.query('UPDATE application_directory_entries SET listed=false WHERE application_id=$1', [meals.id]);
    assert.deepEqual(await related(app.clientId), ['Books']);
    for (let index = 0; index < 6; index++) await openApp(pool, owner.id, `Dish ${index}`, 'food');
    const shown = await related(app.clientId);
    assert.deepEqual([shown.length, await related(app.clientId)], [4, shown], 'at most four, in the same order each time');

    // Being shown as related counts as being shown (INS-003).
    await apps.publishedApplication(books.clientId, false, visibility); await visibility.flush();
    assert.deepEqual((await pool.query("SELECT subject_id,browsed::int,opened::int FROM directory_daily_counts ORDER BY opened DESC")).rows,
      [{ subject_id: books.id, browsed: 0, opened: 1 }, { subject_id: app.id, browsed: 1, opened: 0 }]);
    assert.ok(odd.id);
  } finally { await close(); }
});

test('every category has a code the database accepts and a label', () => {
  for (const [code, label] of Object.entries(applicationCategories)) { assert.match(code, /^[a-z]{2,30}$/); assert.ok(label.length > 3); }
});
