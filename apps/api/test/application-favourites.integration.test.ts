import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { AccountExportStore } from '../src/account-export.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `favourite-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://favourites.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://favourites.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function app(pool: Pool, owner: string, name: string, visibility = 'discoverable') {
  const id = randomUUID(), clientId = `fav-${id.slice(0, 8)}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,$7,'authenticated_open','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`, visibility]);
  return { id, clientId };
}

test('favourites and last use belong to one person and appear only in their own list', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), apps = new ApplicationStore(pool, []), connections = new AccountConnectionsStore(pool);
  try {
    const owner = await person(pool), ama = await person(pool), kofi = await person(pool);
    const lunch = await app(pool, owner.id, 'Lunch'), ledger = await app(pool, owner.id, 'Ledger');
    const row = async (who: typeof ama, id: string) => (await apps.visible(who.id, who.actor)).find(item => item.id === id)! as { favourite?: true; lastUsedAt?: string };

    assert.deepEqual(await apps.favourite(ama.id, lunch.id, { favourite: true }, ama.actor),
      { contract: 'accesslobby.application-favourite.v0.1', applicationId: lunch.id, favourite: true });
    await apps.favourite(ama.id, lunch.id, { favourite: true }, ama.actor); // Repeating is harmless.
    await connections.record(ama.id, { ...ama.actor, client: ledger.clientId });
    assert.equal((await row(ama, lunch.id)).favourite, true);
    assert(Date.now() - Date.parse((await row(ama, ledger.id)).lastUsedAt!) < 60_000);
    // Nobody else sees either, not even the app's owner.
    for (const other of [owner, kofi]) for (const id of [lunch.id, ledger.id]) {
      const seen = await row(other, id); assert(!('favourite' in seen)); assert(!('lastUsedAt' in seen));
    }

    // A disconnected app is no longer recent; the favourite stays until removed.
    const [connection] = (await connections.connections(ama.id, ama.actor)).connections;
    await connections.disconnect(ama.id, ama.actor, ledger.clientId, { expectedVersion: connection!.version });
    assert(!('lastUsedAt' in await row(ama, ledger.id)));

    const exported = await new AccountExportStore(pool).export(ama.id, ama.actor);
    assert.deepEqual(exported.favouriteApps.map(item => item.applicationName), ['Lunch']);
    assert.deepEqual((await new AccountExportStore(pool).export(kofi.id, kofi.actor)).favouriteApps, []);

    assert.equal((await apps.favourite(ama.id, lunch.id, { favourite: false }, ama.actor)).favourite, false);
    await apps.favourite(ama.id, lunch.id, { favourite: false }, ama.actor);
    assert(!('favourite' in await row(ama, lunch.id)));
  } finally { await close(); }
});

test('an app the person may not see cannot be favourited or guessed, and one hidden later drops out', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), apps = new ApplicationStore(pool, []);
  try {
    const owner = await person(pool), ama = await person(pool);
    const hidden = await app(pool, owner.id, 'Secret', 'hidden'), lunch = await app(pool, owner.id, 'Lunch');
    for (const id of [hidden.id, randomUUID()]) {
      await assert.rejects(apps.favourite(ama.id, id, { favourite: true }, ama.actor), refused(404, 'application_not_found'));
      assert.equal((await apps.favourite(ama.id, id, { favourite: false }, ama.actor)).favourite, false, 'Removing says nothing about the app');
    }
    await apps.favourite(ama.id, lunch.id, { favourite: true }, ama.actor);
    await pool.query("UPDATE applications SET visibility='hidden' WHERE id=$1", [lunch.id]);
    assert.deepEqual(await apps.visible(ama.id, ama.actor), []);
    // A person with a current grant sees the hidden app, so may keep it.
    await pool.query("INSERT INTO application_grants(application_id,person_id,granted_by,status) VALUES($1,$2,$3,'active')", [hidden.id, ama.id, owner.id]);
    assert.equal((await apps.favourite(ama.id, hidden.id, { favourite: true }, ama.actor)).favourite, true);
  } finally { await close(); }
});

test('only the person\'s own current AccessLobby session changes favourites, with exact input', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), apps = new ApplicationStore(pool, []);
  try {
    const owner = await person(pool), ama = await person(pool), lunch = await app(pool, owner.id, 'Lunch');
    await assert.rejects(apps.favourite(ama.id, lunch.id, { favourite: true }, { ...ama.actor, client: lunch.clientId }), refused(403, 'first_party_only'));
    await assert.rejects(apps.favourite(ama.id, lunch.id, { favourite: true }, owner.actor), (error: any) => error.status === 401);
    await assert.rejects(apps.favourite(ama.id, 'lunch', { favourite: true }, ama.actor), refused(400, 'invalid_id'));
    for (const bad of [null, [], {}, { favourite: 'true' }, { favourite: true, personId: owner.id }]) {
      await assert.rejects(apps.favourite(ama.id, lunch.id, bad, ama.actor), refused(400, 'invalid_application_favourite'));
    }
    assert.equal((await pool.query('SELECT 1 FROM person_favourite_applications')).rowCount, 0);
  } finally { await close(); }
});
