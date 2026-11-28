import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, chmod, symlink, link, unlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { openIsolatedDatabase } from './isolated-database.js';
import { AuthenticationInvalidationError, invalidatePersonAuthentication, personAuthenticationInvalidationContract,
  readAuthenticationInvalidationRequest } from '../src/invalidate-person-authentication.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { PeerSessionError, PeerSessions } from '../src/peer-sessions.js';
import { tokenVerifier } from '../src/auth.js';
import { config } from '../src/config.js';
import { assertOperatorAssurance } from '../src/operator-assurance.js';

const known = (status: number, code: string) => (error: unknown) => error instanceof AuthenticationInvalidationError && error.status === status && error.code === code;
async function fixture() {
  const db = await openIsolatedDatabase(), person = randomUUID(), other = randomUUID(), organization = randomUUID(), app = randomUUID();
  const issuer = 'https://cutoff.fixture.invalid';
  const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), acr: '2',
    issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  const independent = { ...actor, subject: randomUUID(), sid: randomUUID() };
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[person, other]]);
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3),($1,$4,$5)',
    [issuer, actor.subject, person, independent.subject, other]);
  await manageOperatorRole(db.pool, person, 'grant', 'identity_operator', 'owned-cutoff-role');
  await db.pool.query("INSERT INTO organizations(id,name,created_by) VALUES($1,'Retained fixture',$2)", [organization, person]);
  await db.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active')", [organization, person]);
  await db.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge)
    VALUES($1,$2,'Retained request',$3,'https://cutoff.example.test/callback','https://cutoff.example.test/',
      'hidden','grant_required','owned-proof')`, [app, `cutoff-${randomUUID()}`, person]);
  const peers = new PeerSessions(db.pool, issuer, async () => true), operators = new OperatorStore(db.pool);
  const receipt = await peers.issue(actor, person), control = await peers.issue(independent, other);
  const request = { contract: personAuthenticationInvalidationContract, personId: person, expectedStatusVersion: '0', reference: `cutoff-${randomUUID()}` };
  const snapshot = async () => (await db.pool.query(`SELECT
    (SELECT json_agg(json_build_array(id,status) ORDER BY id) FROM persons) AS people,
    (SELECT json_agg(l ORDER BY issuer,subject) FROM iam_subject_links l) AS links,
    (SELECT json_agg(r ORDER BY person_id,role) FROM platform_operator_roles r) AS roles,
    (SELECT json_agg(o ORDER BY id) FROM organizations o) AS organizations,
    (SELECT json_agg(m ORDER BY organization_id,person_id) FROM organization_memberships m) AS memberships,
    (SELECT json_agg(a ORDER BY id) FROM applications a) AS apps`)).rows[0];
  return { ...db, person, other, actor, independent, peers, operators, receipt, control, request, snapshot };
}

test('protected cutoff preserves durable identity/roles/data and ends old local signed acr2 authentication without claiming native MFA', async () => {
  const f = await fixture();
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'cutoff-fixture', alg: 'RS256', use: 'sig' };
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ keys: [jwk] })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const settings = config({ DATABASE_URL: 'unused', OIDC_ISSUER: f.actor.issuer, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web', OPERATOR_MFA_REQUIRED: 'true' });
    const verify = tokenVerifier(settings, `http://127.0.0.1:${(server.address() as { port: number }).port}/jwks`);
    const sign = (issuedAt: number) => new SignJWT({ azp: f.actor.client, sid: f.actor.sid, acr: '2' })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(f.actor.issuer).setSubject(f.actor.subject)
      .setAudience(settings.audience).setIssuedAt(issuedAt).setExpirationTime('5m').sign(privateKey);
    const oldToken = await sign(f.actor.issuedAt), old = await verify(oldToken);
    const roles = await f.operators.require(f.person, 'read'); assertOperatorAssurance(old, roles, true);
    await f.operators.read(f.person, async () => true, old);
    const before = await f.snapshot(), minimumCutoff = Math.floor(Date.now() / 1000) + 1;
    const result = await invalidatePersonAuthentication(f.pool, f.request);
    assert.equal(result.changed, true); assert.equal(result.statusVersion, '1'); assert.equal(result.receiptCount, 1);
    assert.ok(result.sessionNotBefore >= minimumCutoff); assert.deepEqual(await f.snapshot(), before);
    // The signature remains valid. Current DB cutoff, rather than a marker
    // role, rejects the old genuine-claim-shaped local fixture bearer.
    const stillSigned = await verify(oldToken);
    await assert.rejects(f.operators.read(f.person, async () => true, stillSigned), error => error instanceof OperatorError && error.status === 401);
    await assert.rejects(f.peers.status(f.receipt.receipt, f.actor.client), PeerSessionError);
    assert.equal((await f.peers.status(f.control.receipt, f.independent.client)).active, true);
    while (Math.floor(Date.now() / 1000) < result.sessionNotBefore) await delay(10);
    const fresh = await verify(await sign(Math.floor(Date.now() / 1000)));
    assertOperatorAssurance(fresh, await f.operators.require(f.person, 'read'), true);
    await f.operators.read(f.person, async () => true, fresh);
    const newReceipt = await f.peers.issue(fresh, f.person);
    const repeated = await invalidatePersonAuthentication(f.pool, f.request);
    assert.equal(repeated.changed, false); assert.equal(repeated.statusVersion, '1'); assert.equal(repeated.receiptCount, 0);
    assert.equal((await f.peers.status(newReceipt.receipt, fresh.client)).active, true);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await f.close(); }
});

test('cutoff reference is concurrent-idempotent, rejects stale/foreign reuse and leaves unknown targets unchanged', async () => {
  const f = await fixture();
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => invalidatePersonAuthentication(f.pool, f.request)));
    assert.equal(results.filter(result => result.changed).length, 1);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM operator_audit_events WHERE action='person.authentication_invalidated'")).rows[0].n, 1);
    await assert.rejects(invalidatePersonAuthentication(f.pool, { ...f.request, personId: f.other }), known(409, 'authentication_invalidation_reference_conflict'));
    await assert.rejects(invalidatePersonAuthentication(f.pool, { ...f.request, reference: 'different-reference' }), known(409, 'authentication_invalidation_stale'));
    await assert.rejects(invalidatePersonAuthentication(f.pool, { ...f.request, personId: randomUUID(), reference: 'unknown-target-reference' }), known(404, 'authentication_invalidation_person_not_found'));
    assert.equal((await f.peers.status(f.control.receipt, f.independent.client)).active, true);
  } finally { await f.close(); }
});

test('a failed protected audit rolls back the cutoff/version and only-person receipt deletion atomically', async () => {
  const f = await fixture();
  try {
    await f.pool.query(`CREATE FUNCTION fail_cutoff_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.action='person.authentication_invalidated' THEN RAISE EXCEPTION 'owned audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_cutoff_audit BEFORE INSERT ON operator_audit_events FOR EACH ROW EXECUTE FUNCTION fail_cutoff_audit();`);
    await assert.rejects(invalidatePersonAuthentication(f.pool, f.request));
    assert.deepEqual((await f.pool.query('SELECT status_version,session_not_before FROM persons WHERE id=$1', [f.person])).rows[0],
      { status_version: '0', session_not_before: '0' });
    assert.equal((await f.peers.status(f.receipt.receipt, f.actor.client)).active, true);
    assert.equal((await f.peers.status(f.control.receipt, f.independent.client)).active, true);
  } finally { await f.close(); }
});

test('request-file checks reject unsafe modes, symlinks, hardlinks, oversized and ambiguous JSON', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'al-cutoff-file-')), file = join(directory, 'request.json');
  const request = { contract: personAuthenticationInvalidationContract, personId: randomUUID(), expectedStatusVersion: '0', reference: 'owned-file-case' };
  try {
    await writeFile(file, JSON.stringify(request), { mode: 0o600 });
    assert.deepEqual(await readAuthenticationInvalidationRequest(file), request);
    await chmod(file, 0o644); await assert.rejects(readAuthenticationInvalidationRequest(file)); await chmod(file, 0o600);
    await symlink(file, join(directory, 'alias.json')); await assert.rejects(readAuthenticationInvalidationRequest(join(directory, 'alias.json')));
    await link(file, join(directory, 'hard.json')); await assert.rejects(readAuthenticationInvalidationRequest(file)); await unlink(join(directory, 'hard.json'));
    for (const contents of ['x'.repeat(4097), JSON.stringify({ ...request, actor: request.personId }),
      JSON.stringify({ ...request, expectedStatusVersion: 0 }), JSON.stringify(request).replace('"personId":', `"personId":"${randomUUID()}","personId":`),
      Buffer.from([0xff, 0xfe]), '{invalid']) {
      await writeFile(file, contents); await assert.rejects(readAuthenticationInvalidationRequest(file));
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('protected CLI accepts only a private request file and emits categorical output without UUID, reference or database URL', async () => {
  const f = await fixture(), directory = await mkdtemp(join(tmpdir(), 'al-cutoff-cli-')), path = join(directory, 'request.json');
  try {
    const schema = (await f.pool.query('SELECT current_schema() AS schema')).rows[0].schema;
    const database = new URL(process.env.TEST_DATABASE_URL!); database.searchParams.set('options', `-c search_path=${schema}`);
    await writeFile(path, JSON.stringify(f.request), { mode: 0o600 });
    const invoke = async (args: string[]) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/invalidate-person-authentication-cli.ts', ...args],
        { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: database.href }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = ''; child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
      const [status] = await once(child, 'exit');
      for (const value of [f.person, f.other, f.actor.subject, f.actor.sid, f.request.reference, database.href]) {
        assert.equal((stdout + stderr).includes(value), false);
      }
      return { status, stdout, stderr };
    };
    const first = await invoke(['--request', path]); assert.equal(first.status, 0);
    assert.deepEqual(JSON.parse(first.stdout), { event: 'person.authentication_invalidation.completed', changed: true }); assert.equal(first.stderr, '');
    const repeat = await invoke(['--request', path]); assert.equal(repeat.status, 0); assert.equal(JSON.parse(repeat.stdout).changed, false);
    await chmod(path, 0o644); const unsafe = await invoke(['--request', path]); assert.equal(unsafe.status, 1);
    assert.equal(unsafe.stdout, ''); assert.equal(unsafe.stderr.trim(), 'person_authentication_invalidation_failed');
    const invalidArguments = await invoke(['unsupported-argument', 'extra']); assert.equal(invalidArguments.status, 1); assert.equal(invalidArguments.stdout, '');
    assert.equal(invalidArguments.stderr.trim(), 'person_authentication_invalidation_failed');
  } finally { await rm(directory, { recursive: true, force: true }); await f.close(); }
});
