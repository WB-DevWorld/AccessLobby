#!/usr/bin/env node
/** Owned native IAM + loopback SMTP only. No live provider, account or realm is selected. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, chmodSync, writeFileSync, readFileSync, lstatSync, rmSync, existsSync } from 'node:fs';
import { dirname, resolve, join, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHumanMailCapture } from './iam-human-mail-capture.mjs';
import { parsePrivateJson, expectedAccessTokenLifespan } from './request-fixture-recovery-email.mjs';
import { prepareOwnedFullAdminFixture } from './private-native-admin.mjs';

const args = parseArgs({ allowPositionals: false, strict: true, options: { profile: { type: 'string' }, output: { type: 'string' } } }).values;
const profiles = {
  legacy: { version: '26.7.4', iam: 'ghcr.io/wb-devworld/accesslobby-iam@sha256:e0e92a6697f8d022a8e96dbff6966f272687c32ff8637fa331a0fa8ec984653f' },
  selected: { version: '26.8.2', iam: 'ghcr.io/wb-devworld/accesslobby-iam@sha256:8fbfcd269faf349f54bc04e02eac7b33923c6f22d849fee484cd2fa1e6faa791' },
};
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const apiRoot = join(root, 'apps/api'), require = createRequire(join(apiRoot, 'package.json'));
const { jwtVerify, createRemoteJWKSet } = await import(pathToFileURL(require.resolve('jose')).href);
const playwright = await import(pathToFileURL(require.resolve('playwright', { paths: [root] })).href);
const chromium = playwright.chromium ?? playwright.default?.chromium;
const execute = promisify(execFile), owner = randomUUID(), name = 'al-recovery-tool-' + owner;
const selected = profiles[args.profile];
let phase = 'preconditions', container, privateRoot, mailbox, browser, callbackServer, base, issuer, targetId, masterSession;
let masterUntil = 0; const contexts = [], secrets = new Set(), pending = new Map();
const realmName = 'accesslobby-first-party', username = 'al-qual-jane';
const recipient = 'al-human-' + owner + '@example.test';
const password = randomBytes(24).toString('base64url') + '1!aA', adminPassword = randomBytes(32).toString('base64url');
const report = { contract: 'accesslobby.fixture-recovery-email-native.v1', sourceSha: null, profile: args.profile,
  passed: false, runtimeImages: selected ? { iam: selected.iam } : {}, checks: {}, diagnostics: [],
  scope: 'owned_native_iam_loopback_smtp', generatedRealm: true, iamDevelopmentStorage: true,
  deployedForwardEmailTested: false, centralPersonContinuityTested: false, wordPressContinuityTested: false,
  passwordRecoveryComplete: false, liveChanges: false, productionReady: false, cleanup: { passed: false }, startedAt: new Date().toISOString() };
for (const value of [owner, recipient, password, adminPassword, username]) secrets.add(value);
const sleep = ms => new Promise(done => setTimeout(done, ms));
function remember(...values) { for (const value of values) if (typeof value === 'string' && value.length > 3) secrets.add(value); }
async function command(program, argv, { timeout = 30000, env = process.env } = {}) {
  try { return (await execute(program, argv, { cwd: root, timeout, env, maxBuffer: 4 * 1024 * 1024 })).stdout.trim(); }
  catch { throw new Error('owned_command_failed'); }
}
const docker = argv => command('docker', argv);
function note(stage, facts = {}) { if (report.diagnostics.length < 40) report.diagnostics.push({ stage, ...facts }); }
async function freePort() {
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port; await new Promise(done => server.close(done)); return port;
}
async function native(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, redirect: 'manual', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}),
    ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
  assert(r.status < 300 || r.status >= 400); return r;
}
async function adminSession(fresh = false) {
  if (!fresh && masterSession && masterUntil > Date.now()) return masterSession;
  const r = await fetch(base + '/realms/master/protocol/openid-connect/token', { method: 'POST', redirect: 'manual',
    body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username: 'al-recovery-tool-admin', password: adminPassword }),
    signal: AbortSignal.timeout(8000) });
  assert.equal(r.status, 200); const session = await r.json();
  remember(session.access_token, session.refresh_token); assert.equal(typeof session.access_token, 'string');
  const shape = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
  report.nativeAdminTokenShape = { unsignedShapeOnly: true, subjectPresent: typeof shape.sub === 'string' && shape.sub.length > 0,
    sessionPresent: typeof shape.sid === 'string' && shape.sid.length > 0, issuerMatchesFixture: shape.iss === base + '/realms/master' };
  masterSession = session; masterUntil = Date.now() + 20000; return session;
}
async function admin(path, init = {}) {
  const r = await native('/admin/' + path, { ...init, token: (await adminSession()).access_token });
  note(phase, { nativeStatus: r.status }); assert(r.ok);
  return r.status === 204 || r.status === 201 ? null : r.json();
}
function actionLink(raw) {
  assert.equal(typeof raw, 'string'); assert(Buffer.byteLength(raw, 'latin1') <= 262144);
  const variants = [raw, raw.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))];
  for (const match of raw.matchAll(/Content-Transfer-Encoding:\s*base64[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)/gi)) variants.push(Buffer.from(match[1], 'base64').toString('utf8'));
  const links = new Set();
  for (const text of variants) for (const match of text.replaceAll('&amp;', '&').matchAll(/https?:\/\/[^\s<>"']+/g)) {
    let u; try { u = new URL(match[0]); } catch { continue; }
    if (u.origin === base && u.pathname === '/realms/' + realmName + '/login-actions/action-token' && !u.username && !u.password && !u.hash &&
        u.searchParams.getAll('key').length === 1 && /^[A-Za-z0-9._-]+$/.test(u.searchParams.get('key') ?? '')) links.add(u.href);
  }
  assert.equal(links.size, 1); const link = [...links][0]; remember(link); return link;
}
async function contextPage() {
  const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
  const page = await context.newPage(); page.setDefaultTimeout(15000); return page;
}
async function confirmation(page) {
  const link = page.locator('#kc-info-message a[href]');
  if (await link.count() === 1 && await link.isVisible()) {
    const destination = new URL(await link.getAttribute('href'), page.url());
    if (destination.origin === base && destination.pathname === '/realms/' + realmName + '/login-actions/action-token') {
      remember(destination.href); await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), link.click()]);
    }
  }
}
async function runTool(config, { send = false, tokenOverride } = {}) {
  const session = tokenOverride ? { access_token: tokenOverride } : await adminSession(true);
  const sessionPath = join(privateRoot, 'human-session.json');
  writeFileSync(sessionPath, JSON.stringify({ contract: 'accesslobby.private-iam-admin-session.v1', access_token: session.access_token }), { mode: 0o600 });
  const configPath = join(privateRoot, 'recovery-request.json');
  writeFileSync(configPath, JSON.stringify({ ...config, sessionFile: sessionPath }), { mode: 0o600 });
  const argv = [join(root, 'infra/scripts/request-fixture-recovery-email.mjs'), '--config', configPath, '--api-package-root', apiRoot, ...(send ? ['--send'] : [])];
  let stdout, status;
  try { const r = await execute(process.execPath, argv, { cwd: root, timeout: 60000, maxBuffer: 16384, env: { ...process.env, CI: 'true' } }); stdout = r.stdout; status = 0; }
  catch (error) { stdout = error.stdout; status = error.code; }
  assert.equal(typeof stdout, 'string'); assert(Buffer.byteLength(stdout) <= 16384);
  const receipt = parsePrivateJson(stdout.trim()); assert.equal(receipt.contract, 'accesslobby.fixture-recovery-email-request.v1');
  for (const secret of secrets) assert(!JSON.stringify(receipt).includes(secret));
  note(phase, { toolExitCode: Number.isSafeInteger(status) ? status : null, preflightPassed: receipt.preflightPassed,
    requestAttempted: receipt.requestAttempted, requestAccepted: receipt.requestAccepted,
    guardedRefusal: ['fixture_contact_mismatch', 'fixture_identity_mismatch', 'private_human_session_required', 'recovery_operation_already_recorded'].includes(receipt.error),
    refusal: ['fixture_contact_mismatch', 'fixture_identity_mismatch', 'private_human_session_required', 'recovery_operation_already_recorded'].includes(receipt.error) ? receipt.error : null,
    ...(receipt.adminSessionFacts ? { adminSessionFacts: Object.fromEntries(Object.entries(receipt.adminSessionFacts)
      .filter(([key, value]) => ['signaturesIssuerAndTimeValidated', 'subjectUuidPresent', 'nativeSessionIdPresent',
        'humanClientMatched', 'bearerTypeMatched', 'timestampsInteger', 'issuedWithinFiveMinutes',
        'atLeastTenSecondsRemain', 'lifespanWithinBound'].includes(key) && typeof value === 'boolean')) } : {}) });
  return { receipt, status, session };
}

try {
  assert(selected && process.platform === 'linux' && process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true');
  assert(isAbsolute(args.output) && isAbsolute(process.env.RUNNER_TEMP ?? ''));
  const outputParent = lstatSync(dirname(args.output));
  assert(outputParent.isDirectory() && !outputParent.isSymbolicLink() && outputParent.uid === process.getuid() && (outputParent.mode & 0o077) === 0);
  assert(!existsSync(args.output));
  const image = JSON.parse(await docker(['image', 'inspect', selected.iam]));
  assert.equal(image.length, 1); assert.equal(image[0].Os, 'linux'); assert.equal(image[0].Architecture, 'amd64'); assert(image[0].RepoDigests.includes(selected.iam));
  report.sourceSha = await command('git', ['rev-parse', 'HEAD']); assert.match(report.sourceSha, /^[a-f0-9]{40}$/);
  privateRoot = mkdtempSync(join(process.env.RUNNER_TEMP, 'al-recovery-tool-')); chmodSync(privateRoot, 0o700); remember(privateRoot);
  const envPath = join(privateRoot, 'engine.env');
  writeFileSync(envPath, 'KC_BOOTSTRAP_ADMIN_USERNAME=al-recovery-tool-admin\nKC_BOOTSTRAP_ADMIN_PASSWORD=' + adminPassword + '\n', { mode: 0o600 });
  base = 'http://127.0.0.1:' + await freePort(); issuer = base + '/realms/' + realmName;
  phase = 'native_engine_start';
  container = name;
  await docker(['run', '-d', '--name', name, '--label', 'accesslobby.recovery-tool.owner=' + owner, '--network', 'host',
    '--env-file', envPath, selected.iam, 'start-dev', '--http-host=127.0.0.1', '--http-port=' + new URL(base).port, '--hostname=' + base]);
  for (let i = 0; i < 120; i++) { try { await adminSession(); break; } catch { if (i === 119) throw new Error('owned_engine_not_ready'); await sleep(500); } }
  phase = 'owned_full_admin_token_setup';
  report.adminTokenFixture = await prepareOwnedFullAdminFixture({ read: path => admin(path.slice('/admin/'.length)),
    write: (path, body) => admin(path.slice('/admin/'.length), { method: 'PUT', body }) });
  masterSession = undefined; masterUntil = 0;
  const info = await admin('serverinfo'); assert.equal(info.systemInfo.version, selected.version); report.engineVersion = info.systemInfo.version;
  mailbox = await createHumanMailCapture([recipient]);
  phase = 'owned_unverified_fixture_setup';
  await admin('realms', { method: 'POST', body: { realm: realmName, enabled: true, sslRequired: 'none', loginTheme: 'accesslobby',
    registrationAllowed: false, resetPasswordAllowed: false, verifyEmail: false, duplicateEmailsAllowed: false,
    // Mirror the reconciled first-party realm the tool checks, not the engine default.
    accessTokenLifespan: expectedAccessTokenLifespan(),
    adminEventsEnabled: true, adminEventsDetailsEnabled: false,
    smtpServer: { host: mailbox.host, port: String(mailbox.port), from: 'fixture@example.test', auth: 'false', ssl: 'false', starttls: 'false' },
    users: [{ username, enabled: true, email: recipient, emailVerified: false, firstName: 'Recovery', lastName: 'Fixture',
      credentials: [{ type: 'password', value: password, temporary: false }] },
    { username: 'al-qual-other-owned', enabled: true, email: 'unused@example.test', emailVerified: false, firstName: 'Other', lastName: 'Fixture' }] } });
  const users = await admin('realms/' + realmName + '/users?' + new URLSearchParams({ username, exact: 'true' }));
  assert.equal(users.length, 1); targetId = users[0].id; remember(targetId); assert.equal(users[0].emailVerified, false);
  const otherUsers = await admin('realms/' + realmName + '/users?' + new URLSearchParams({ username: 'al-qual-other-owned', exact: 'true' }));
  assert.equal(otherUsers.length, 1); remember(otherUsers[0].id);
  report.checks.nativeEngineAndOwnedTarget = true;
  browser = await chromium.launch();
  phase = 'genuine_native_verification_setup';
  await admin('realms/' + realmName + '/users/' + targetId + '/execute-actions-email?lifespan=180', { method: 'PUT', body: ['VERIFY_EMAIL'] });
  const verificationMail = await mailbox.waitFor(recipient), verification = await contextPage();
  const vResponse = await verification.goto(actionLink(verificationMail.raw), { waitUntil: 'domcontentloaded' });
  note(phase, { documentStatus: vResponse.status(), messageCaptured: true }); assert.equal(vResponse.status(), 200);
  let verified = false;
  for (let i = 0; i < 30; i++) {
    await confirmation(verification);
    const user = await admin('realms/' + realmName + '/users/' + targetId); verified = user.emailVerified === true;
    if (verified) break; await sleep(300);
  }
  assert(verified); report.checks.genuineOwnedEmailVerificationSetup = true;
  const stateDirectory = join(privateRoot, 'journal'); await command('mkdir', ['-m', '700', stateDirectory]);
  const config = { contract: 'accesslobby.fixture-recovery-email-config.v1', profile: 'owned-native-fixture', base, issuer,
    engineVersion: selected.version, target: { id: targetId, username, email: recipient },
    approval: { reference: 'OWNED-NATIVE-RECOVERY-TOOL', quiescentFixture: true }, stateDirectory, operationId: randomUUID() };
  const beforeMail = mailbox.count();
  phase = 'cli_readonly_preflight'; const preflight = await runTool(config);
  assert.equal(preflight.status, 0); assert.equal(preflight.receipt.preflightPassed, true); assert.equal(preflight.receipt.requestAttempted, false);
  assert.equal(mailbox.count(), beforeMail); report.checks.cliReadOnlyPreflightNoDelivery = true;
  phase = 'cli_wrong_contact_refusal';
  const wrongContact = await runTool({ ...config, operationId: randomUUID(), target: { ...config.target, email: 'unapproved@example.test' } }, { send: true });
  assert.equal(wrongContact.status, 2); assert.equal(wrongContact.receipt.error, 'fixture_contact_mismatch');
  phase = 'cli_wrong_subject_refusal';
  const wrongSubject = await runTool({ ...config, operationId: randomUUID(), target: { ...config.target, id: otherUsers[0].id } }, { send: true });
  assert.equal(wrongSubject.status, 2); assert.equal(wrongSubject.receipt.error, 'fixture_identity_mismatch');
  assert.equal(mailbox.count(), beforeMail); report.checks.cliWrongSubjectAndContactRefused = true;

  phase = 'genuine_peer_bearer_setup';
  let callbackSubject, peerToken;
  callbackServer = createServer(async (request, response) => {
    try {
      const u = new URL(request.url, 'http://127.0.0.1'), flow = pending.get(u.searchParams.get('state'));
      assert(u.pathname === '/callback' && flow && u.searchParams.get('code') && !u.searchParams.has('error')); pending.delete(u.searchParams.get('state'));
      const exchanged = await fetch(issuer + '/protocol/openid-connect/token', { method: 'POST', redirect: 'manual',
        body: new URLSearchParams({ client_id: 'ci-recovery-peer', grant_type: 'authorization_code', code: u.searchParams.get('code'),
          code_verifier: flow.verifier, redirect_uri: callbackOrigin + '/callback' }), signal: AbortSignal.timeout(8000) });
      assert.equal(exchanged.status, 200); const tokens = await exchanged.json(); remember(tokens.access_token, tokens.id_token, tokens.refresh_token);
      const checked = await jwtVerify(tokens.id_token, createRemoteJWKSet(new URL(issuer + '/protocol/openid-connect/certs')),
        { issuer, audience: 'ci-recovery-peer', algorithms: ['RS256'] });
      assert.equal(checked.payload.nonce, flow.nonce); assert.equal(checked.payload.sub, targetId);
      callbackSubject = checked.payload.sub; peerToken = tokens.access_token;
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end('<h1>Owned sign-in completed</h1>');
    } catch { response.writeHead(403); response.end('Owned sign-in refused'); }
  });
  callbackServer.listen(0, '127.0.0.1'); await once(callbackServer, 'listening');
  const callbackOrigin = 'http://127.0.0.1:' + callbackServer.address().port;
  await admin('realms/' + realmName + '/clients', { method: 'POST', body: { clientId: 'ci-recovery-peer', enabled: true,
    publicClient: true, protocol: 'openid-connect', standardFlowEnabled: true, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
    redirectUris: [callbackOrigin + '/callback'], webOrigins: [callbackOrigin], defaultClientScopes: ['basic', 'profile', 'email'],
    attributes: { 'pkce.code.challenge.method': 'S256' } } });
  const peerPage = await contextPage(), state = randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url'), nonce = randomBytes(24).toString('base64url');
  remember(state, verifier, nonce); pending.set(state, { verifier, nonce });
  const auth = new URL(issuer + '/protocol/openid-connect/auth'); auth.search = new URLSearchParams({ client_id: 'ci-recovery-peer', redirect_uri: callbackOrigin + '/callback',
    response_type: 'code', scope: 'openid profile email', state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
  await peerPage.goto(auth.href, { waitUntil: 'domcontentloaded' });
  await peerPage.locator('input[name="username"]').fill(username); await peerPage.locator('input[name="password"]').fill(password);
  await peerPage.locator('#kc-login').click(); await peerPage.getByRole('heading', { name: 'Owned sign-in completed', exact: true }).waitFor();
  assert.equal(callbackSubject, targetId); assert.equal(typeof peerToken, 'string');
  phase = 'cli_native_peer_bearer_refusal'; const wrongBearer = await runTool({ ...config, operationId: randomUUID() }, { send: true, tokenOverride: peerToken });
  assert.equal(wrongBearer.status, 2); assert.equal(wrongBearer.receipt.error, 'private_human_session_required'); assert.equal(mailbox.count(), beforeMail);
  report.checks.nativePeerBearerRefused = true;

  phase = 'cli_valid_recovery_request';
  const beforeCredentials = await admin('realms/' + realmName + '/users/' + targetId + '/credentials');
  const requested = await runTool(config, { send: true });
  assert.equal(requested.status, 0); assert.equal(requested.receipt.requestAccepted, true); assert.equal(requested.receipt.deliveryObserved, false);
  assert.equal(requested.receipt.passwordRecoveryComplete, false); assert.equal(requested.receipt.borrowedAdminSessionEnded, false);
  const recoveryMail = await mailbox.waitFor(recipient, beforeMail); assert.equal(mailbox.count(), beforeMail + 1);
  const borrowedClaims = (await jwtVerify(requested.session.access_token,
    createRemoteJWKSet(new URL(base + '/realms/master/protocol/openid-connect/certs')),
    { issuer: base + '/realms/master', algorithms: ['RS256'] })).payload;
  remember(borrowedClaims.sub, borrowedClaims.sid);
  const borrowedReadback = await native('/admin/realms/master/users/' + borrowedClaims.sub + '/sessions', { token: requested.session.access_token });
  assert.equal(borrowedReadback.status, 200); assert((await borrowedReadback.json()).some(s => s.id === borrowedClaims.sid));
  note(phase, { borrowedHumanSessionStillPresent: true });
  report.checks.oneNativeRecoveryRequestAndSinkDelivery = true;
  phase = 'cli_idempotency_refusal'; const repeat = await runTool(config, { send: true });
  assert.equal(repeat.status, 2); assert.equal(repeat.receipt.error, 'recovery_operation_already_recorded'); assert.equal(mailbox.count(), beforeMail + 1);
  report.checks.repeatedOperationDoesNotResend = true;
  const afterCredentials = await admin('realms/' + realmName + '/users/' + targetId + '/credentials');
  assert.equal(JSON.stringify(afterCredentials), JSON.stringify(beforeCredentials));
  const unchangedRealm = await admin('realms/' + realmName), unchangedUser = await admin('realms/' + realmName + '/users/' + targetId);
  assert.equal(unchangedRealm.resetPasswordAllowed, false); assert.equal(unchangedRealm.verifyEmail, false);
  assert.equal(unchangedRealm.accessTokenLifespan, expectedAccessTokenLifespan()); assert.equal(unchangedUser.id, targetId); assert.equal(unchangedUser.emailVerified, true);
  report.checks.targetCredentialAndPolicyPreservedByRequest = true;
  phase = 'genuine_native_update_password_form'; const action = await contextPage();
  const aResponse = await action.goto(actionLink(recoveryMail.raw), { waitUntil: 'domcontentloaded' }); assert.equal(aResponse.status(), 200);
  await confirmation(action); await action.locator('#kc-passwd-update-form').waitFor({ state: 'visible' });
  const form = action.locator('#kc-passwd-update-form'), formAction = new URL(await form.getAttribute('action'), action.url());
  assert.equal((await form.getAttribute('method')).toLowerCase(), 'post'); assert.equal(formAction.origin, base);
  assert.equal(formAction.pathname, '/realms/' + realmName + '/login-actions/required-action'); assert.equal(formAction.searchParams.get('execution'), 'UPDATE_PASSWORD');
  note(phase, { nativePasswordFormVisible: true, nativePasswordActionMatched: true }); report.checks.nativeUpdatePasswordForm = true;
  phase = 'caller_owned_master_session_cleanup';
  const sessionsBefore = await admin('realms/master/users/' + borrowedClaims.sub + '/sessions'); assert(sessionsBefore.some(s => s.id === borrowedClaims.sid));
  const logout = await fetch(base + '/realms/master/protocol/openid-connect/logout', { method: 'POST', redirect: 'manual',
    body: new URLSearchParams({ client_id: 'admin-cli', refresh_token: requested.session.refresh_token }), signal: AbortSignal.timeout(8000) });
  assert.equal(logout.status, 204); masterSession = undefined; masterUntil = 0;
  const sessionsAfter = await admin('realms/master/users/' + borrowedClaims.sub + '/sessions'); assert(!sessionsAfter.some(s => s.id === borrowedClaims.sid));
  report.checks.callerOwnedMasterSessionCleanupObserved = true;
  assert.equal(Object.keys(report.checks).length, 10); assert(Object.values(report.checks).every(value => value === true));
  report.passed = true;
} catch (error) {
  report.failurePhase = phase; report.failureCategory = ['AssertionError', 'TimeoutError', 'AbortError'].includes(error?.name) ? error.name : 'owned_native_fixture_failure';
  report.passed = false; process.exitCode = 1;
} finally {
  const failures = [];
  for (const context of contexts.reverse()) try { await context.close(); } catch { failures.push('browser_context'); }
  try { await browser?.close(); } catch { failures.push('browser'); }
  if (callbackServer?.listening) { callbackServer.closeAllConnections(); try { await new Promise(done => callbackServer.close(done)); } catch { failures.push('callback_listener'); } }
  try { await mailbox?.close(); } catch { failures.push('mail_capture'); }
  if (container) {
    try {
      const present = await docker(['ps', '-aq', '--filter', 'name=^/' + name + '$']);
      if (present) {
        assert.equal(await docker(['inspect', '--format', '{{index .Config.Labels "accesslobby.recovery-tool.owner"}}', name]), owner);
        await docker(['rm', '-f', '-v', name]);
      }
      assert.equal(await docker(['ps', '-aq', '--filter', 'label=accesslobby.recovery-tool.owner=' + owner]), '');
    } catch { failures.push('owned_engine'); }
  }
  if (privateRoot) try {
    assert(lstatSync(privateRoot).isDirectory() && !lstatSync(privateRoot).isSymbolicLink()); rmSync(privateRoot, { recursive: true }); assert(!existsSync(privateRoot));
  } catch { failures.push('private_fixture_files'); }
  report.cleanup = { passed: failures.length === 0, failedSteps: failures, prePulledImagePreserved: true };
  if (!report.cleanup.passed) { report.passed = false; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString();
  const encoded = JSON.stringify(report, null, 2) + '\n';
  for (const secret of secrets) if (encoded.includes(secret)) throw new Error('private_fixture_report_refused');
  writeFileSync(args.output, encoded, { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ contract: report.contract, profile: report.profile, passed: report.passed,
    failurePhase: report.failurePhase ?? null, completedChecks: Object.keys(report.checks).length, cleanupPassed: report.cleanup.passed,
    liveChanges: false, productionReady: false }));
}
