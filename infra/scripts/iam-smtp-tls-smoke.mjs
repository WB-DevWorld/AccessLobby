#!/usr/bin/env node
/** Genuine SMTP STARTTLS chain/name checks in a NEW CI engine. No live provider or mailbox. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, writeFile, chmod, lstat, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSmtpTlsCertificates, createSmtpTlsPeer, assertSmtpTlsCase } from './iam-smtp-tls-fixture.mjs';

const repository = resolve(new URL('../..', import.meta.url).pathname), execute = promisify(execFile);
const label = 'accesslobby.smtp-tls-fixture', sha = value => createHash('sha256').update(value).digest('hex');

export async function main() {
  const tag = randomUUID(), realm = 'al-smtp-tls-' + tag, username = 'al-smtp-admin-' + tag;
  const bootstrapPassword = randomBytes(32).toString('hex'), smtpUser = 'al-smtp-' + tag;
  const smtpPassword = randomBytes(32).toString('hex'), recipient = 'al-smtp-' + tag + '@example.test';
  const report = { contract: 'accesslobby.native-smtp-tls.v1', disposable: true,
    scope: 'isolated_native_smtp_starttls_name_and_chain_validation', fixtureCaOnly: true,
    jreDefaultTrustBundleQualified: false, actualLiveMailProviderTested: false, actualMailboxDeliveryTested: false,
    stagingQualified: false, productionQualified: false, startedAt: new Date().toISOString(), checks: {}, cases: [], passed: false };
  const resources = new Set(), peers = [], deadline = Date.now() + 240000;
  let phase = 'prerequisites', dockerReady = false, cleaning = false, directory, base, adminToken;
  function remaining(maximum = 20000) {
    if (cleaning) return maximum;
    const value = Math.min(maximum, deadline - Date.now()); assert(value > 0, 'Owned SMTP qualification deadline elapsed'); return value;
  }
  async function command(program, args, maximum = 20000) {
    try { return (await execute(program, args, { cwd: repository, timeout: remaining(maximum), maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: homedir(), LANG: 'C.UTF-8' } })).stdout.trim(); }
    catch { throw new Error('owned_smtp_fixture_command_failed'); }
  }
  const docker = (args, maximum) => command('docker', args, maximum);
  async function own(id) {
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(await docker(['inspect', '--format', '{{index .Config.Labels "' + label + '"}}', id]), tag);
  }
  async function freePort() {
    const socket = createServer(); await new Promise(done => socket.listen(0, '127.0.0.1', done));
    const port = socket.address().port; await new Promise(done => socket.close(done)); return port;
  }
  const request = (url, init = {}) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(remaining(15000)) });
  async function mintAdmin() {
    const response = await request(base + '/realms/master/protocol/openid-connect/token', { method: 'POST',
      body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username, password: bootstrapPassword }) });
    assert.equal(response.status, 200); adminToken = (await response.json()).access_token; assert.equal(typeof adminToken, 'string');
  }
  async function admin(path, init = {}, expected = 200) {
    const response = await request(base + '/admin/realms' + path, { ...init, headers: { authorization: 'Bearer ' + adminToken,
      ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    assert.equal(response.status, expected); return response;
  }
  try {
    assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
    await docker(['version']); dockerReady = true;
    report.source = await command('git', ['rev-parse', 'HEAD']); assert.match(report.source, /^[a-f0-9]{40}$/);
    report.dirtyWorktree = Boolean(await command('git', ['status', '--porcelain', '--untracked-files=normal']));
    const image = await docker(['image', 'inspect', '--format', '{{.Id}}', 'accesslobby-iam:ci']);
    assert.match(image, /^sha256:[a-f0-9]{64}$/); report.imageId = image;
    directory = await mkdtemp(join(await realpath(homedir()), '.accesslobby-smtp-tls-')); await chmod(directory, 0o700);
    assert(!directory.includes(','));
    const certDirectory = join(directory, 'certificates'); await mkdir(certDirectory, { mode: 0o700 });
    phase = 'owned_test_certificates'; const certificates = await createSmtpTlsCertificates(certDirectory);
    report.certificateFacts = certificates.facts; const publicCaSha = sha(await readFile(certificates.publicCaPath));
    const env = join(directory, 'iam.env');
    await writeFile(env, 'KC_DB=dev-file\nKC_BOOTSTRAP_ADMIN_USERNAME=' + username + '\nKC_BOOTSTRAP_ADMIN_PASSWORD=' + bootstrapPassword + '\n', { mode: 0o600, flag: 'wx' });
    assert.equal((await lstat(env)).mode & 0o777, 0o600);
    base = 'http://127.0.0.1:' + await freePort();
    phase = 'owned_native_engine_start';
    const container = await docker(['create', '--name', 'al-smtp-tls-' + tag, '--label', label + '=' + tag,
      '--network', 'host', '--memory', '1536m', '--env-file', env,
      '--mount', 'type=bind,source=' + certificates.publicCaPath + ',target=/opt/keycloak/conf/owned-smtp-ca.pem,readonly',
      image, 'start-dev', '--http-host=127.0.0.1', '--http-port=' + new URL(base).port,
      '--truststore-paths=/opt/keycloak/conf/owned-smtp-ca.pem']);
    resources.add(container); await own(container); await docker(['start', container]);
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      try { await mintAdmin(); break; } catch {}
      await new Promise(done => setTimeout(done, 500));
    }
    assert(adminToken, 'Owned native engine did not become ready');
    const info = await request(base + '/admin/serverinfo', { headers: { authorization: 'Bearer ' + adminToken } });
    assert.equal(info.status, 200); const system = (await info.json()).systemInfo;
    assert.equal(system?.version, '26.8.2'); report.engineVersion = system.version;
    if (typeof system.javaVersion === 'string' && /^[0-9.+_-]{1,64}$/.test(system.javaVersion)) report.javaVersion = system.javaVersion;
    phase = 'owned_admin_recipient';
    const users = await (await admin('/master/users?' + new URLSearchParams({ exact: 'true', username }))).json();
    assert.equal(users.length, 1); assert.equal(users[0].username, username);
    const id = users[0].id; assert.match(id, /^[a-f0-9-]{36}$/);
    const verifiedBefore = users[0].emailVerified;
    await admin('/master/users/' + id, { method: 'PUT', body: JSON.stringify({ email: recipient }) }, 204);
    const fixture = await (await admin('/master/users/' + id)).json();
    assert.equal(fixture.email, recipient); assert.equal(fixture.emailVerified, verifiedBefore);
    report.checks.onlyNewFixtureAdminRecipientConfiguredWithoutVerificationClaim = true;
    await admin('', { method: 'POST', body: JSON.stringify({ realm, enabled: true, sslRequired: 'none',
      registrationAllowed: false, verifyEmail: false, resetPasswordAllowed: false, accessTokenLifespan: 300 }) }, 201);
    const before = await (await admin('/' + realm)).json();
    const smtpBefore = sha(JSON.stringify(before.smtpServer ?? {}));
    for (const kind of ['trusted_matching_host', 'trusted_wrong_host', 'untrusted_matching_host']) {
      phase = kind;
      const peer = await createSmtpTlsPeer({ ...certificates.cases[kind], recipient, username: smtpUser, password: smtpPassword });
      peers.push(peer); await mintAdmin();
      const response = await request(base + '/admin/realms/' + realm + '/testSMTPConnection', { method: 'POST',
        headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json' }, body: JSON.stringify({
        host: peer.host, port: String(peer.port), from: 'al-smtp-fixture@example.test', auth: 'true', user: smtpUser,
        password: smtpPassword, ssl: 'false', starttls: 'true', timeout: '5000', connectionTimeout: '5000', writeTimeout: '5000' }) });
      await response.body?.cancel();
      const snapshot = peer.snapshot(); report.cases.push({ case: kind, smtpHost: peer.host, nativeHttpStatus: response.status, peer: snapshot });
      assertSmtpTlsCase(kind, response.status, snapshot);
      await peer.close(); peers.splice(peers.indexOf(peer), 1);
      report.checks[kind] = true;
    }
    phase = 'native_configuration_and_input_readback';
    const after = await (await admin('/' + realm)).json();
    assert.equal(sha(JSON.stringify(after.smtpServer ?? {})), smtpBefore);
    assert.equal(after.verifyEmail, false); assert.equal(after.accessTokenLifespan, 300);
    assert.equal(sha(await readFile(certificates.publicCaPath)), publicCaSha);
    report.checks.nativeStoredSmtpAndVerificationTokenPolicyUnchanged = true;
    report.checks.fixturePublicCaInputUnchanged = true;
    report.checks.noCredentialOrMessageAfterRejectedCertificate = true;
    report.passed = true;
  } catch (error) {
    report.failure = { phase, category: ['AssertionError', 'TimeoutError', 'AbortError'].includes(error?.name) ? error.name : 'owned_smtp_fixture_failure' };
  } finally {
    cleaning = true; const failures = [];
    for (const peer of peers) { try { await peer.close(); } catch { failures.push('owned_smtp_peer'); } }
    if (dockerReady) {
      try {
        const found = await docker(['ps', '--all', '--no-trunc', '--filter', 'label=' + label + '=' + tag, '--format', '{{.ID}}']);
        for (const id of found ? found.split('\n') : []) { await own(id); resources.add(id); }
      } catch { failures.push('owned_container_inventory'); }
      for (const id of resources) { try { await own(id); await docker(['rm', '--force', '--volumes', id], 30000); } catch { failures.push('owned_container'); } }
      try { assert.equal(await docker(['ps', '--all', '--no-trunc', '--filter', 'label=' + label + '=' + tag, '--format', '{{.ID}}']), ''); }
      catch { failures.push('owned_inventory_final'); }
    }
    if (directory) {
      try {
        const value = await lstat(directory); assert(value.isDirectory() && !value.isSymbolicLink()); assert.equal(value.mode & 0o777, 0o700);
        await rm(directory, { recursive: true, force: false });
        try { await lstat(directory); throw new Error('private_inputs_retained'); } catch (error) { assert.equal(error.code, 'ENOENT'); }
      } catch { failures.push('private_inputs'); }
    }
    report.cleanup = { passed: failures.length === 0, failedSteps: failures }; report.passed &&= failures.length === 0;
    report.finishedAt = new Date().toISOString();
    const output = resolve(process.env.IAM_SMTP_TLS_OUTPUT ?? 'artifacts/iam-smtp-tls'); await mkdir(output, { recursive: true });
    await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    console.info(report.passed ? 'IAM_SMTP_TLS_NATIVE_PASS' : 'IAM_SMTP_TLS_NATIVE_FAIL');
  }
  return report.passed ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main();
