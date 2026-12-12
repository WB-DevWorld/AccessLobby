import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationLogoStore, applicationLogo, maximumLogoBytes } from '../src/application-logo.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';

const enabled = { skip: !process.env.TEST_DATABASE_URL };
const rejected = (code: string) => (error: unknown) => error instanceof OperatorError && error.code === code;
function png(width = 128, height = 128, bytes = 100) {
  const image = Buffer.alloc(bytes);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(image);
  image.writeUInt32BE(width, 16); image.writeUInt32BE(height, 20);
  return image;
}
const encoded = (...size: Parameters<typeof png>) => png(...size).toString('base64');

test('logos are bounded PNG images with sensible dimensions', () => {
  assert.deepEqual(applicationLogo(encoded()), png());
  assert.equal(applicationLogo(encoded(512, 128, maximumLogoBytes)).length, maximumLogoBytes);
  for (const value of [undefined, '', 5, 'not base64!', Buffer.from('<svg onload="alert(1)"/>'.repeat(5)).toString('base64'),
    Buffer.from('GIF89a'.repeat(20)).toString('base64'), encoded(128, 128, 40), encoded(128, 128, maximumLogoBytes + 1)]) {
    assert.throws(() => applicationLogo(value), rejected('invalid_application_logo'));
  }
  for (const size of [[32, 32], [4096, 2048], [640, 64], [0, 128]] as const) {
    assert.throws(() => applicationLogo(encoded(...size)), rejected('invalid_application_logo_size'));
  }
});

test('only an application operator publishes a logo, and only while the app is active', enabled, async () => {
  const database = await openIsolatedDatabase(), { pool } = database;
  try {
    const operator = randomUUID(), owner = randomUUID(), reader = randomUUID(), appId = randomUUID(), clientId = `logo-${randomUUID()}`;
    await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[operator, owner, reader]]);
    await manageOperatorRole(pool, operator, 'grant', 'application_operator', 'logo-operator-fixture');
    await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'logo-reader-fixture');
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,
      trust_class,status,activated_at,origin_challenge,origin_verified_at,review_reference)
      VALUES($1,$2,'Logo fixture',$3,'https://logo.example.test/callback','https://logo.example.test/','hidden','grant_required',
      'first_party','active',now(),'fixture-proof',now(),'fixture-approved')`, [appId, clientId, owner]);
    const store = new ApplicationLogoStore(pool, new OperatorStore(pool));
    const first = await store.get(operator, appId);
    assert.equal(first.canManage, true); assert.equal(first.logo.png, null);
    assert.equal((await store.get(reader, appId)).canManage, false);
    assert.equal(await store.published(clientId), null);
    const body = { png: encoded(), expectedVersion: first.logo.version, reference: 'issue:logo' };
    for (const actor of [owner, reader]) await assert.rejects(store.set(actor, appId, body), rejected('operator_access_denied'));
    await assert.rejects(store.set(operator, appId, { ...body, extra: true }), rejected('invalid_application_logo'));

    const saved = await store.set(operator, appId, body);
    assert.equal(saved.logo.png, body.png); assert.deepEqual(await store.published(clientId), png());
    await assert.rejects(store.set(operator, appId, body), rejected('stale_application_logo'));

    await pool.query("UPDATE applications SET status='suspended' WHERE id=$1", [appId]);
    assert.equal(await store.published(clientId), null);
    const suspended = await store.get(operator, appId);
    await assert.rejects(store.set(operator, appId, { ...body, expectedVersion: suspended.logo.version }), rejected('application_logo_unavailable'));
    await pool.query("UPDATE applications SET status='active' WHERE id=$1", [appId]);

    const current = await store.get(operator, appId);
    const removed = await store.set(operator, appId, { png: null, expectedVersion: current.logo.version, reference: 'issue:logo-remove' });
    assert.equal(removed.logo.png, null); assert.equal(await store.published(clientId), null);
    const audit = await pool.query("SELECT action,reference FROM operator_audit_events WHERE target_type='application' ORDER BY id");
    assert.deepEqual(audit.rows, [{ action: 'application.logo_set', reference: 'issue:logo' },
      { action: 'application.logo_removed', reference: 'issue:logo-remove' }]);
    for (const hidden of ['accesslobby-web', 'unknown-client', '../applications']) assert.equal(await store.published(hidden), null);
  } finally { await database.close(); }
});
