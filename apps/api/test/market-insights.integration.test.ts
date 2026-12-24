import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { marketFigure, MarketInsightsStore } from '../src/market-insights.js';
import { OrganizationChoiceStore } from '../src/organization-choices.js';
import { OrganizationStore } from '../src/organizations.js';
import { SharingRecordStore } from '../src/sharing-record.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
async function people() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async () => {
    const actor = { issuer: 'https://market.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
  };
  const app = async (clientId: string, owner: string, status = 'active') => {
    const id = randomUUID();
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
        activated_at,origin_verified_at,origin_verified_host,review_reference)
      VALUES($1,$2,$3,$4,$5,$6,'hidden','authenticated_open',$7,$8,'first_party',now(),now(),$9,'test:market')`,
    [id, clientId, `App ${clientId}`, owner, `https://${clientId}.example.test/callback`, `https://${clientId}.example.test/`, randomBytes(32).toString('hex'), status, `${clientId}.example.test`]);
    return id;
  };
  return { pool, close, signIn, app };
}

test('a market figure needs enough owners, enough people and no dominant owner', () => {
  const good = { people: 24, owners: 5, largestOwner: 12 };
  assert.equal(marketFigure(good), 20);
  for (const bad of [{ owners: 4 }, { people: 9 }, { largestOwner: 13 }, { people: 0, owners: 0, largestOwner: 0 }]) assert.equal(marketFigure({ ...good, ...bad }), null, JSON.stringify(bad));
});

test('a manager sees rounded totals of other owners only, and nothing before there are enough', async () => {
  const f = await people();
  try {
    const manager = await f.signIn(), stranger = await f.signIn(), mine = await f.app('mine', manager.id);
    await f.app('mine-too', manager.id);
    const store = new MarketInsightsStore(f.pool), read = (who = manager) => store.detail(who.id, mine, who.actor);
    const crowd: string[] = [];
    for (let index = 0; index < 24; index += 1) crowd.push((await f.signIn()).id);
    const use = (clientId: string, ids: string[], first = 5, last = 1) => f.pool.query(`INSERT INTO person_application_connections(person_id,client_id,first_connected_at,last_signed_in_at)
      SELECT unnest($1::uuid[]),$2,now()-make_interval(days => $3),now()-make_interval(days => $4)`, [ids, clientId, first, last]);
    for (let index = 0; index < 4; index += 1) { await f.app(`market-${index}`, (await f.signIn()).id); await use(`market-${index}`, crowd.slice(index * 5, index * 5 + 5), index < 2 ? 40 : 5); }
    await use('mine', crowd.slice(0, 7)); await use('mine-too', crowd);
    const early = await read();
    assert.deepEqual(early.market, { joined: null, joinedBefore: null, seen: null, returnedShare: null }, 'Four owners are too few, and the reader\'s own second app does not count');
    assert.deepEqual(early.own, { joined: 7, joinedBefore: 0, seen: 7, returnedShare: null });

    await f.app('market-4', (await f.signIn()).id); await use('market-4', crowd.slice(20), 40);
    const { market } = await read();
    // 24 people were seen across five owners. Only two of those owners had newcomers, so that stays hidden.
    assert.deepEqual(market, { joined: null, joinedBefore: null, seen: 20, returnedShare: null });
    for (let index = 0; index < 5; index += 1) { await f.app(`more-${index}`, (await f.signIn()).id); await use(`more-${index}`, crowd.slice(index * 4, index * 4 + 4), index % 2 ? 50 : 40); }
    assert.equal((await read()).market.returnedShare, 100);
    // One big owner hides the figure again.
    await f.app('giant', (await f.signIn()).id); await use('giant', crowd);
    assert.equal((await read()).market.seen, null);

    const text = JSON.stringify(await read());
    for (const id of crowd) assert(!text.includes(id));
    assert(!/market-\d|giant/.test(text), 'No other app is named');
    await assert.rejects(read(stranger), (error: unknown) => error instanceof ApplicationError && error.status === 404);
  } finally { await f.close(); }
});

test('the sharing record keeps every choice of organization with its date, for the person alone', async () => {
  const f = await people();
  try {
    const person = await f.signIn(), other = await f.signIn();
    await f.app('today-app', other.id);
    const company = await new OrganizationStore(f.pool).create(person.id, 'Sample company');
    const record = (who = person) => new SharingRecordStore(f.pool).record(who.id, who.actor);
    assert.deepEqual((await record()).apps, []);
    await f.pool.query("INSERT INTO person_application_connections(person_id,client_id) VALUES($1,'today-app')", [person.id]);
    const choices = new OrganizationChoiceStore(f.pool, { forApplications: async () => new Map() });
    await choices.choose(person.id, person.actor, 'today-app', { organizationId: company.id, expectedVersion: 0 });
    await choices.choose(person.id, person.actor, 'today-app', { organizationId: null, expectedVersion: 1 });
    const { apps } = await record();
    assert.deepEqual([apps.length, apps[0]!.name, apps[0]!.disconnectedAt], [1, 'App today-app', null]);
    assert.deepEqual(apps[0]!.organizationChoices.map(item => [item.organizationName, item.none]), [[null, true], ['Sample company', false]]);
    await f.pool.query("UPDATE person_application_connections SET disconnected_at=now() WHERE person_id=$1", [person.id]);
    assert((await record()).apps[0]!.disconnectedAt, 'A disconnected app stays in the record');
    assert.deepEqual((await record(other)).apps, []);
  } finally { await f.close(); }
});
