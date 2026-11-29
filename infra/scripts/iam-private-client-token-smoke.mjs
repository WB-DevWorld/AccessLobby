#!/usr/bin/env node
/** Actual26.8.2 private provisioning against a new owned engine, never a live realm. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { withScopedClientToken } from './private-client-token.mjs';

const repository = resolve(new URL('../..', import.meta.url).pathname), execute = promisify(execFile);
const base = 'http://127.0.0.1:8080', realm = 'accesslobby-first-party', issuer = base + '/realms/' + realm;
const label = 'accesslobby.private-provision-fixture';

export async function main() {
  const tag = randomUUID(), name = 'al-private-provision-' + tag, username = 'al-private-admin-' + tag;
  const password = randomBytes(32).toString('hex');
  const report = { contract: 'accesslobby.native-private-provision.v1', disposable: true,
    scope: 'isolated_native_private_client_and_mapper_provisioning', applicationRegistryActivationTested: false,
    actualLiveIamTested: false, productionQualified: false, startedAt: new Date().toISOString(), checks: {}, passed: false };
  let container, directory, adminToken, usedCredential, refusedCredential, phase = 'prerequisites', dockerReady = false;
  const resources = new Set();
  async function command(args, timeout = 20000) {
    try { return (await execute('docker', args, { cwd: repository, timeout, maxBuffer: 1024 * 1024 })).stdout.trim(); }
    catch { throw new Error('owned_private_fixture_command_failed'); }
  }
  async function own(id) {
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(await command(['inspect', '--format', '{{index .Config.Labels "' + label + '"}}', id]), tag);
  }
  const request = (url, options = {}) => fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000) });
  async function token() {
    const response = await request(base + '/realms/master/protocol/openid-connect/token', { method: 'POST',
      body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username, password }) });
    assert.equal(response.status, 200); adminToken = (await response.json()).access_token;
    assert.equal(typeof adminToken, 'string'); return adminToken;
  }
  async function admin(path, options = {}, credential = adminToken, status = 200) {
    const response = await request(base + '/admin/realms' + path, { ...options, headers: {
      authorization: 'Bearer ' + credential, ...(options.body ? { 'content-type': 'application/json' } : {}) } });
    assert.equal(response.status, status); return response;
  }
  const temporaryClients = async () => (await (await admin('/' + realm + '/clients')).json())
    .filter(value => value.clientId.startsWith('accesslobby-private-provision-'));
  async function requireStillCurrent(credential) {
    const { createLocalJWKSet, jwtVerify } = createRequire(new URL('../../apps/api/package.json', import.meta.url))('jose');
    const response = await request(issuer + '/protocol/openid-connect/certs'); assert.equal(response.status, 200);
    const { payload } = await jwtVerify(credential, createLocalJWKSet(await response.json()), { issuer,
      audience: base + '/admin/realms/' + realm, algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'aud', 'iat', 'exp'] });
    assert(payload.exp > Math.floor(Date.now() / 1000) + 30, 'Expiry cannot prove temporary credential deletion');
  }
  try {
    assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
    await command(['version']); dockerReady = true;
    report.source = (await execute('git', ['rev-parse', 'HEAD'], { cwd: repository })).stdout.trim();
    assert.match(report.source, /^[a-f0-9]{40}$/);
    const socket = createServer(); await new Promise((done, reject) => { socket.once('error', reject); socket.listen(8080, '127.0.0.1', done); });
    await new Promise(done => socket.close(done));
    const image = await command(['image', 'inspect', '--format', '{{.Id}}', 'accesslobby-iam:ci']);
    assert.match(image, /^sha256:[a-f0-9]{64}$/); report.imageId = image;
    directory = await mkdtemp(join(homedir(), '.accesslobby-private-provision-')); await chmod(directory, 0o700);
    const env = join(directory, 'iam.env'); await writeFile(env,
      'KC_BOOTSTRAP_ADMIN_USERNAME=' + username + '\nKC_BOOTSTRAP_ADMIN_PASSWORD=' + password + '\n', { mode: 0o600, flag: 'wx' });
    phase = 'engine_start';
    container = await command(['create', '--name', name, '--label', label + '=' + tag, '--network', 'host', '--memory', '1536m',
      '--env-file', env, image, 'start-dev', '--http-host=127.0.0.1', '--http-port=8080']);
    resources.add(container); await own(container); await command(['start', container]);
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      try { await token(); break; } catch {}
      await new Promise(done => setTimeout(done, 500));
    }
    assert(adminToken, 'Owned engine did not start');
    const info = await request(base + '/admin/serverinfo', { headers: { authorization: 'Bearer ' + adminToken } });
    assert.equal(info.status, 200); assert.equal((await info.json()).systemInfo?.version, '26.8.2'); report.engineVersion = '26.8.2';
    phase = 'owned_realm';
    await admin('', { method: 'POST', body: JSON.stringify({ realm, enabled: true, sslRequired: 'none',
      registrationAllowed: false, resetPasswordAllowed: false, accessTokenLifespan: 300,
      adminEventsEnabled: true, adminEventsDetailsEnabled: false }) }, adminToken, 201);
    assert.equal((await temporaryClients()).length, 0);
    phase = 'native_ephemeral_provision';
    const fixtureClient = 'al-owned-consumer-' + tag;
    await withScopedClientToken({ base, issuer, adminToken }, async credential => {
      usedCredential = credential;
      const created = await admin('/' + realm + '/clients', { method: 'POST', body: JSON.stringify({ clientId: fixtureClient,
        protocol: 'openid-connect', enabled: true, publicClient: true, standardFlowEnabled: true,
        implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false, fullScopeAllowed: false,
        redirectUris: ['https://consumer.example.test/callback'], webOrigins: ['https://consumer.example.test'],
        defaultClientScopes: ['basic', 'profile', 'email'], optionalClientScopes: [], attributes: { 'pkce.code.challenge.method': 'S256' } }) }, credential, 201);
      const id = created.headers.get('location')?.split('/').at(-1); assert.match(id, /^[a-f0-9-]{36}$/);
      await admin('/' + realm + '/clients/' + id + '/protocol-mappers/models', { method: 'POST', body: JSON.stringify({
        name: 'owned-api-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
        config: { 'included.custom.audience': 'accesslobby-api', 'id.token.claim': 'false', 'access.token.claim': 'true' } }) }, credential, 201);
      const value = await (await admin('/' + realm + '/clients/' + id, {}, credential)).json();
      assert.equal(value.clientId, fixtureClient); assert.equal(value.serviceAccountsEnabled, false);
      assert.equal(value.fullScopeAllowed, false); assert.equal(value.attributes['pkce.code.challenge.method'], 'S256');
      assert.deepEqual(value.redirectUris, ['https://consumer.example.test/callback']);
      assert(!value.defaultClientScopes.includes('kc-admin-api'));
      assert.equal(value.protocolMappers.filter(value => value.name === 'owned-api-audience' &&
        value.config['included.custom.audience'] === 'accesslobby-api').length, 1);
      report.checks.nativeAdminScopeAudienceAndExactTemporaryRolesVerified = true;
      report.checks.nativeClientAndProtocolMapperWrittenAndReadBack = true;
      report.checks.consumerReceivedNoAdministrativeScopeOrServiceAccount = true;
    });
    assert.equal((await temporaryClients()).length, 0); report.checks.temporaryCredentialDeletedAfterSuccess = true;
    await requireStillCurrent(usedCredential);
    await (await admin('/' + realm + '/clients', {}, usedCredential, 401)).body?.cancel();
    phase = 'native_callback_failure_cleanup';
    await assert.rejects(withScopedClientToken({ base, issuer, adminToken }, async credential => {
      refusedCredential = credential;
      throw new Error('owned_callback_refused');
    }), /owned_callback_refused/);
    assert.equal((await temporaryClients()).length, 0); report.checks.temporaryCredentialDeletedAfterCallbackRefusal = true;
    await requireStillCurrent(refusedCredential);
    await (await admin('/' + realm + '/clients', {}, refusedCredential, 401)).body?.cancel();
    report.checks.deletedCredentialsCannotAuthorizeBeforeTheirSignedExpiry = true;
    const audit = await (await admin('/' + realm + '/admin-events')).json();
    assert(audit.some(value => value.operationType === 'CREATE' && value.resourceType === 'PROTOCOL_MAPPER'));
    assert(audit.some(value => value.operationType === 'DELETE' && value.resourceType === 'CLIENT'));
    report.checks.nativeAdministrativeAuditRecorded = true;
    report.passed = true;
  } catch (error) {
    report.failure = { phase, category: ['AssertionError', 'TimeoutError', 'AbortError'].includes(error?.name) ? error.name : 'owned_private_fixture_failure' };
  } finally {
    const failed = [];
    if (dockerReady) {
      try {
        const found = await command(['ps', '--all', '--no-trunc', '--filter', 'label=' + label + '=' + tag, '--format', '{{.ID}}']);
        for (const id of found ? found.split('\n') : []) { await own(id); resources.add(id); }
      } catch { failed.push('owned_inventory'); }
      for (const id of resources) {
        try { await own(id); await command(['rm', '--force', '--volumes', id], 30000); }
        catch { failed.push('owned_container'); }
      }
    }
    if (directory) { try { await rm(directory, { recursive: true, force: false }); } catch { failed.push('private_inputs'); } }
    report.cleanup = { passed: failed.length === 0, failedSteps: failed }; report.passed &&= failed.length === 0;
    report.finishedAt = new Date().toISOString();
    const output = resolve(process.env.IAM_PRIVATE_PROVISION_OUTPUT ?? 'artifacts/iam-private-provision');
    await mkdir(output, { recursive: true }); await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.info(report.passed ? 'IAM_PRIVATE_PROVISION_NATIVE_PASS' : 'IAM_PRIVATE_PROVISION_NATIVE_FAIL');
  }
  return report.passed ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main();
