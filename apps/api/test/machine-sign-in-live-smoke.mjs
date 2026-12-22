/** CI acceptance with native disposable Keycloak and PostgreSQL (MID-002). The
 * people, organization and review are synthetic; the client, the signed
 * assertions, the tokens and the switch-off are real. Never run it against
 * staging or pass credentials as command-line arguments. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Pool } from 'pg';
import { tokenVerifier } from '../dist/auth.js';
import { migrationFiles } from '../dist/migration-files.js';
import { machineClientId, machineEntry, machineTokenVerifier, parseMachineKey } from '../dist/machine-sign-in.js';
import { machineSignInTick } from '../dist/machine-sign-in-worker.js';
import { withScopedClientToken } from '../../../infra/scripts/private-client-token.mjs';

const disposableDatabase = 'postgres://accesslobby:test-only-password@127.0.0.1:5432/accesslobby_iam_lifecycle';
if (process.argv.length !== 2 || process.env.CI !== 'true' || process.env.TEST_DATABASE_URL !== disposableDatabase || !process.env.IAM_SMOKE_TOKEN) {
  throw new Error('Machine sign-in acceptance requires the dedicated disposable CI database and private token environment');
}
const base = 'http://127.0.0.1:8080', issuer = `${base}/realms/accesslobby-first-party`, adminToken = process.env.IAM_SMOKE_TOKEN;
const tokenEndpoint = `${issuer}/protocol/openid-connect/token`, jwks = `${issuer}/protocol/openid-connect/certs`;
const suffix = randomBytes(8).toString('hex'), schema = `almachine_${suffix}`;
const adminDatabase = new Pool({ connectionString: disposableDatabase, max: 1 });
const pool = new Pool({ connectionString: disposableDatabase, max: 4, options: `-c search_path=${schema}`, statement_timeout: 15000 });
const owner = randomUUID(), reviewer = randomUUID(), app = randomUUID(), id = randomUUID(), clientId = `ci-machine-app-${suffix}`;
let stage = 'setup', failed = false, created = false;

const admin = (path, init = {}) => fetch(`${base}/admin/realms/accesslobby-first-party${path}`, { ...init,
  headers: { authorization: `Bearer ${adminToken}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
const clients = async () => (await (await admin(`/clients?clientId=${machineClientId(id)}`)).json()).filter(client => client.clientId === machineClientId(id));
const work = () => withScopedClientToken({ base, issuer, adminToken }, token => machineSignInTick({ pool, base }, async () => token));

async function newKey(algorithm) {
  const pair = await generateKeyPair(algorithm, { extractable: true });
  return { algorithm, privateKey: pair.privateKey, ...await parseMachineKey(await exportJWK(pair.publicKey)) };
}
async function submit(key) {
  await pool.query(`INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by) VALUES($1,$2,$3,$4)
    ON CONFLICT (machine_identity_id) DO UPDATE SET public_key=$2,key_id=$3,revision=machine_identity_sign_in.revision+1,status='waiting',
      attempts=0,next_attempt_at=clock_timestamp(),ready_at=NULL`, [id, JSON.stringify(key.key), key.keyId, owner]);
}
/** What a real service does: sign a one-minute assertion with its own private key. */
async function signIn(key, extra = {}) {
  const assertion = await new SignJWT({}).setProtectedHeader({ alg: key.algorithm, kid: key.keyId }).setIssuer(machineClientId(id)).setSubject(machineClientId(id))
    .setAudience(issuer).setIssuedAt().setExpirationTime('50s').setJti(randomUUID()).sign(key.privateKey);
  const response = await fetch(tokenEndpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), body: new URLSearchParams({
    grant_type: 'client_credentials', client_id: machineClientId(id), client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: assertion, ...extra }) });
  return { status: response.status, body: await response.json() };
}

try {
  await adminDatabase.query(`CREATE SCHEMA ${schema}`); created = true;
  for (const migration of migrationFiles) await pool.query(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, reviewer]]);
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host,review_reference)
    VALUES($1,$2,'Machine test app',$3,'https://machine.example.test/callback','https://machine.example.test/','hidden','grant_required',$4,'active','first_party',now(),now(),'machine.example.test','ci:machine')`,
  [app, clientId, owner, randomBytes(32).toString('hex')]);
  await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_person_id,created_by,responsible_person_id,expires_at,status,decided_by,decided_at,decision_reference)
    VALUES($1,'ai_agent','CI agent','Proves that an agent can sign in.',$2,$2,$2,now()+interval '1 day','approved',$3,now(),'ci:machine')`, [id, owner, reviewer]);
  await pool.query("INSERT INTO machine_identity_applications VALUES($1,$2,'read')", [id, app]);

  stage = 'sign_in_with_own_key';
  const verify = machineTokenVerifier(issuer, jwks);
  const first = await newKey('ES256');
  await submit(first);
  assert.equal((await signIn(first)).status, 401, 'No client exists before the worker runs');
  assert.deepEqual(await work(), { machine: 'ready', identityId: id });
  const session = await signIn(first);
  assert.equal(session.status, 200, 'The registered key signs in');
  assert.equal(session.body.refresh_token, undefined);
  assert(session.body.expires_in <= 300);
  const claims = JSON.parse(Buffer.from(session.body.access_token.split('.')[1], 'base64url').toString('utf8'));
  for (const claim of ['realm_access', 'resource_access', 'email', 'name']) assert.equal(claims[claim], undefined, `The token carries no ${claim}`);
  const machine = await verify(session.body.access_token);
  assert.equal(machine.identityId, id);
  const entry = await machineEntry(pool, machine, clientId);
  assert.deepEqual([entry.identity.id, entry.application], [id, { clientId, access: 'read' }]);
  await assert.rejects(machineEntry(pool, machine, 'another-app'), /machine_access_denied/);

  stage = 'token_is_no_use_elsewhere';
  // Even if its client were allowed as an app, the person API refuses the audience.
  await assert.rejects(tokenVerifier({ issuer, audience: 'accesslobby-api', allowedClients: [machineClientId(id)] }, jwks)(session.body.access_token));
  for (const path of ['/users', '/clients']) {
    assert([401, 403].includes((await fetch(`${base}/admin/realms/accesslobby-first-party${path}`, { headers: { authorization: `Bearer ${session.body.access_token}` } })).status));
  }
  assert.notEqual((await signIn(await newKey('ES256'))).status, 200, 'Another key is refused');

  stage = 'replace_key';
  const second = await newKey('RS256');
  await submit(second);
  await assert.rejects(machineEntry(pool, machine, clientId), /machine_access_denied/, 'Replacing a key stops the old token at once');
  assert.deepEqual(await work(), { machine: 'ready', identityId: id });
  assert.notEqual((await signIn(first)).status, 200, 'The old key no longer signs in');
  assert.equal((await clients()).length, 1);
  await new Promise(done => setTimeout(done, 1100));
  const replaced = await signIn(second);
  assert.equal(replaced.status, 200);
  const current = await verify(replaced.body.access_token);
  assert.equal((await machineEntry(pool, current, clientId)).application.access, 'read');

  stage = 'stop';
  await pool.query("UPDATE machine_identities SET status='stopped',stopped_by=$2,stopped_at=now(),version=version+1 WHERE id=$1", [id, owner]);
  await assert.rejects(machineEntry(pool, current, clientId), /machine_access_denied/, 'A stop counts before the token ends');
  assert.deepEqual(await work(), { machine: 'closed', identityId: id });
  assert.equal((await clients())[0].enabled, false);
  assert.notEqual((await signIn(second)).status, 200, 'A stopped identity cannot sign in');
  assert.deepEqual(await work(), { machine: 'idle' });
  console.info('NATIVE_MACHINE_SIGN_IN_PASS own-key no-secret app-check key-replacement stop');
} catch (error) {
  failed = true;
  // No tokens, keys or response bodies are printed.
  console.error(`NATIVE_MACHINE_SIGN_IN_FAIL ${stage}: ${error?.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] : error?.name}`);
} finally {
  try { for (const client of await clients()) await admin(`/clients/${client.id}`, { method: 'DELETE' }); assert.equal((await clients()).length, 0); }
  catch { failed = true; console.error('NATIVE_MACHINE_SIGN_IN_FAIL own-client-cleanup'); }
  await pool.end();
  if (created) await adminDatabase.query(`DROP SCHEMA ${schema} CASCADE`);
  await adminDatabase.end();
}
if (failed) process.exitCode = 1;
