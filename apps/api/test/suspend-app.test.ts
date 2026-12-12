import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationStore } from '../src/applications.js';
import { proofValue } from '../src/origin-proof.js';
import { disableIamClient, suspendRegistry } from '../src/suspend-app.js';

test('private IAM suspension disables and reads back the exact client, retrying safely', async () => {
  let enabled = true, puts = 0;
  const base = 'http://iam:8080/admin/realms/accesslobby-first-party/clients';
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer scoped-token');
    if (String(url) === `${base}?clientId=my-app`) return Response.json([{ id: 'kc-id', clientId: 'my-app' }]);
    if (String(url) === `${base}/kc-id` && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.clientId, 'my-app');
      assert.equal(body.enabled, false);
      puts++; enabled = false;
      return new Response(null, { status: 204 });
    }
    if (String(url) === `${base}/kc-id`) return Response.json({ id: 'kc-id', clientId: 'my-app', enabled });
    throw new Error(`Unexpected IAM URL ${url}`);
  }) as typeof fetch;
  assert.equal(await disableIamClient('http://iam:8080', 'accesslobby-first-party', 'scoped-token', 'my-app', fakeFetch), 'disabled');
  assert.equal(await disableIamClient('http://iam:8080', 'accesslobby-first-party', 'scoped-token', 'my-app', fakeFetch), 'disabled');
  assert.equal(puts, 1);
});

test('IAM suspension rejects identity drift or failed readback', async () => {
  const base = 'http://iam:8080/admin/realms/accesslobby-first-party/clients';
  const drift = (async (url: string | URL | Request) => String(url) === `${base}?clientId=my-app`
    ? Response.json([{ id: 'kc-id', clientId: 'my-app' }]) : Response.json({ id: 'kc-id', clientId: 'another-app', enabled: true })) as typeof fetch;
  await assert.rejects(disableIamClient('http://iam:8080', 'accesslobby-first-party', 'token', 'my-app', drift),
    /identity changed/);
  const noReadback = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === `${base}?clientId=my-app`) return Response.json([{ id: 'kc-id', clientId: 'my-app' }]);
    if (init?.method === 'PUT') return new Response(null, { status: 204 });
    return Response.json({ id: 'kc-id', clientId: 'my-app', enabled: true });
  }) as typeof fetch;
  await assert.rejects(disableIamClient('http://iam:8080', 'accesslobby-first-party', 'token', 'my-app', noReadback),
    /still enabled/);
});

test('registry suspension denies an active client before IAM disable and is idempotent',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const { pool, close } = await openIsolatedDatabase();
    let challenge = '';
    const apps = new ApplicationStore(pool, [], async () => [[proofValue(challenge)]]);
    const owner = randomUUID();
    try {
      await pool.query("INSERT INTO persons(id,status) VALUES ($1,'active')", [owner]);
      const app = await apps.request(owner, { clientId: `stop-${randomUUID()}`, name: 'Staging app',
        redirectUri: 'https://staging.example.test/callback', logoutUri: 'https://staging.example.test/',
        visibility: 'discoverable', admission: 'authenticated_open' });
      challenge = app.originVerificationValue.slice('accesslobby-verify='.length);
      await assert.rejects(suspendRegistry(pool, app.id, 'ticket-1234'), /Only an activated/);
      await apps.verifyOrigin(owner, app.id);
      await pool.query("UPDATE applications SET status = 'active', trust_class = 'first_party', activated_at = now() WHERE id = $1", [app.id]);
      assert.equal(await apps.allowedClient(app.clientId), true);
      assert.equal(await suspendRegistry(pool, app.id, 'ticket-1234'), app.clientId);
      assert.equal(await apps.allowedClient(app.clientId), false);
      assert.equal(await suspendRegistry(pool, app.id, 'ticket-1234'), app.clientId);
      await assert.rejects(suspendRegistry(pool, app.id, 'different-reference'), /original reference/);
      const state = await pool.query<{ status: string; suspension_reference: string }>(
        'SELECT status, suspension_reference FROM applications WHERE id = $1', [app.id]);
      assert.deepEqual(state.rows[0], { status: 'suspended', suspension_reference: 'ticket-1234' });
      const events = await pool.query('SELECT action FROM application_events WHERE application_id = $1 AND action = $2',
        [app.id, 'application.suspended']);
      assert.equal(events.rowCount, 1);
    } finally { await close(); }
  });

async function activeRegistryFixture(clientId = `cli-${randomUUID().slice(0, 12)}`) {
  const database = await openIsolatedDatabase();
  const owner = randomUUID(), other = randomUUID(), appId = randomUUID(), otherApp = randomUUID();
  await database.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, other]]);
  for (const [id, client] of [[appId, clientId], [otherApp, `kept-${randomUUID().slice(0, 12)}`]] as const) {
    await database.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,
      visibility,admission,trust_class,status,activated_at,origin_challenge,origin_verified_at,origin_verified_host,review_reference)
      VALUES($1,$2,'CLI suspension fixture',$3,'https://cli-suspension.example.test/callback','https://cli-suspension.example.test/',
      'hidden','authenticated_open','first_party','active',now(),'fixture-proof',now(),'_accesslobby-verify.cli-suspension.example.test','fixture-approved')`,
    [id, client, owner]);
  }
  const otherClient = (await database.pool.query<{ client_id: string }>('SELECT client_id FROM applications WHERE id=$1', [otherApp])).rows[0]!.client_id;
  // Synthetic receipt digests only; no bearer or receipt value exists in this fixture.
  const receipt = async (client: string, person: string) => database.pool.query(`INSERT INTO peer_session_receipts(receipt_hash,issuer,sid,client_id,person_id,expires_at)
    VALUES(encode(sha256(gen_random_uuid()::text::bytea),'hex'),'https://iam.cli.example.test/realms/accesslobby-first-party',$3,$1,$2,now()+interval '5 minutes')`,
  [client, person, randomUUID()]);
  for (const person of [owner, other]) { await receipt(clientId, person); await receipt(otherClient, person); }
  const count = async (sql: string, values: unknown[]) => (await database.pool.query<{ n: number }>(sql, values)).rows[0]!.n;
  return { ...database, owner, appId, clientId, otherClient, count };
}

test('CLI suspension matches the console registry effects: receipts, audit, CLI actor and idempotent retry',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await activeRegistryFixture();
    try {
      assert.equal(await suspendRegistry(f.pool, f.appId, 'change:cli-4321'), f.clientId);
      const row = (await f.pool.query('SELECT status,suspension_reference,suspended_by,suspended_at IS NOT NULL AS stamped FROM applications WHERE id=$1', [f.appId])).rows[0];
      assert.deepEqual(row, { status: 'suspended', suspension_reference: 'change:cli-4321', suspended_by: null, stamped: true });
      assert.equal(await f.count('SELECT count(*)::int AS n FROM peer_session_receipts WHERE client_id=$1', [f.clientId]), 0);
      assert.equal(await f.count('SELECT count(*)::int AS n FROM peer_session_receipts WHERE client_id=$1', [f.otherClient]), 2,
        'Another client keeps its receipts');
      const audit = (await f.pool.query(`SELECT actor_person_id,action,target_type,target_id,reference FROM operator_audit_events
        WHERE target_id=$1`, [f.appId])).rows;
      assert.deepEqual(audit, [{ actor_person_id: null, action: 'application.suspended', target_type: 'application', target_id: f.appId, reference: 'change:cli-4321' }]);
      // A retry to finish the IAM disable changes nothing and writes no duplicate history.
      assert.equal(await suspendRegistry(f.pool, f.appId, 'change:cli-4321'), f.clientId);
      assert.equal(await f.count('SELECT count(*)::int AS n FROM operator_audit_events WHERE target_id=$1', [f.appId]), 1);
      assert.equal(await f.count("SELECT count(*)::int AS n FROM application_events WHERE application_id=$1 AND action='application.suspended'", [f.appId]), 1);
      await assert.rejects(suspendRegistry(f.pool, f.appId, 'change:other-ref'), /original reference/);
      await assert.rejects(suspendRegistry(f.pool, f.appId, 'unsafe free text'), /reference required/);
    } finally { await f.close(); }
  });

for (const clientId of ['accesslobby-web', 'accesslobby-api']) {
  test(`CLI suspension refuses the protected ${clientId} registration without any change`, { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await activeRegistryFixture(clientId);
    try {
      await assert.rejects(suspendRegistry(f.pool, f.appId, 'change:protected-1'), /protected/);
      assert.equal((await f.pool.query('SELECT status FROM applications WHERE id=$1', [f.appId])).rows[0].status, 'active');
      assert.equal(await f.count('SELECT count(*)::int AS n FROM peer_session_receipts WHERE client_id=$1', [clientId]), 2);
      assert.equal(await f.count('SELECT count(*)::int AS n FROM operator_audit_events', []), 0);
    } finally { await f.close(); }
  });
}

test('CLI suspension audit failure rolls back status, receipts and application history together', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await activeRegistryFixture();
  try {
    await f.pool.query(`CREATE FUNCTION fail_cli_suspension_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      RAISE EXCEPTION 'synthetic audit failure'; END $$;
      CREATE TRIGGER fail_cli_suspension_audit BEFORE INSERT ON operator_audit_events FOR EACH ROW EXECUTE FUNCTION fail_cli_suspension_audit();`);
    await assert.rejects(suspendRegistry(f.pool, f.appId, 'change:cli-audit'), /synthetic audit failure/);
    assert.equal((await f.pool.query('SELECT status FROM applications WHERE id=$1', [f.appId])).rows[0].status, 'active');
    assert.equal(await f.count('SELECT count(*)::int AS n FROM peer_session_receipts WHERE client_id=$1', [f.clientId]), 2);
    assert.equal(await f.count('SELECT count(*)::int AS n FROM application_events WHERE application_id=$1', [f.appId]), 0);
  } finally { await f.close(); }
});
