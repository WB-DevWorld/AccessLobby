/** Diagnostic only. Actual pinned 8f API + 26.7.4 IAM + selected 00f consumer.
 * All containers, database users, client registrations and active/admission
 * records are owned disposable fixtures. This is not DNS/review/activation,
 * live rollout, old-engine security approval or production acceptance. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const requireApi = createRequire(resolve(root, 'apps/api/package.json'));
const { Pool } = requireApi('pg');
const { createRemoteJWKSet, jwtVerify } = await import(pathToFileURL(requireApi.resolve('jose')).href);
const source = '00f143a5683b5d70073ef3c2b0badd87951b82b1';
const apiSource = '8f63578deb485a9457522f2b8ff0d4b89bb2c588';
const publicationEvidenceSource = 'f437f9f6740ca6b2f22ff525bae74aa263967afd';
const images = {
  api: 'ghcr.io/wb-devworld/accesslobby-api@sha256:0b9f19a0dfe2698308f21b80f2414a64aca30a1e65cf9af6f4512091dd556ada',
  iam: 'ghcr.io/wb-devworld/accesslobby-iam@sha256:e0e92a6697f8d022a8e96dbff6966f272687c32ff8637fa331a0fa8ec984653f',
  consumer: 'ghcr.io/wb-devworld/accesslobby-reference-consumer@sha256:b0017c89b6ba004c90ca3eb027964a1201f6bc125429cd01a6bad3010cc21d5f',
  postgres: 'postgres:17.11',
};
const output = resolve(root, 'artifacts/mixed-consumer-native');
mkdirSync(output, { recursive: true });
const report = { contract: 'accesslobby.mixed-consumer-native.v1', passed: false, startedAt: new Date().toISOString(),
  diagnosticSource: null, unchangedSource: source, apiSource, consumerSource: source, images,
  isolatedNativeFixture: true, syntheticIssuer: false, mockApi: false, liveChanges: false,
  seededActiveApplications: true, domainProofReviewActivationTested: false, webRuntimeTested: false,
  priorEngineSecurityApproved: false, productionReady: false, stagingAccepted: false,
  logoutInvestigation: { priorSource: 'e83fd95ed1dbc261bd161fdf60d72e09d38b627a', priorRun: 46421970181,
    priorJob: 141859147744, priorReportSha256: '3532bebb99411b7a7b9f42dc00694af9eaf79a02f51b6712ed5b3289259c5476',
    priorResult: 'FAIL', priorCompletedChecks: 5, failureCategory: 'browser_timeout', timeoutCauseEstablished: false },
  priorFailure: { source: '94ed9eec8f4e62e35d861c3e7c6442a3d3519baf', run: 46419033895, job: 141849094134,
    reportSha256: '82d6a29c839a6cd42881debf30713bc058586c3cd29bdf713d7b7f1e60a280e1',
    result: 'FAIL', phase: 'native_identity_receipt_and_local_policy', causeEstablished: false,
    interpretation: 'original_failure_retained_followup_proves_fixture_profile_page_block_only',
    followup: { source: '4978cc4d2d2f55bcac52f6451789c9d014e0e0b1', run: 46421094422, job: 141856157573,
      reportSha256: '4980daaa525147fada05829297f14bd52caa2aa2834ec1727e406eb9f8481eac', result: 'FAIL',
      demonstratedBlock: 'native_automatic_profile_required_action_before_consumer_callback', nativeDocumentStatus: 200,
      nativeProfileFormVisible: true, allThreeProfileFieldsAbsent: true, storedRequiredActionCount: 0,
      consumerCallbackReached: false, broaderConsumerInteroperabilityEstablished: false } },
  runtimeProfile: { iamCommand: 'start-dev', iamStorage: 'ephemeral_development_storage',
    identityDatabase: 'PostgreSQL17.11', iamUsesPostgresql: false, realmConfiguration: 'generated_legacy_fixture',
    transport: 'loopback_HTTP', actualHostTlsClientsSettingsTested: false },
  receiptEvidence: { responseEnvelopeDirectlyObserved: false,
    mechanism: 'strict_registered_consumer_callback_real_db_sid_receipt_and_runtime_status',
    expectedCheckSeconds: 30, expectedGraceSeconds: 90, expectationSource: apiSource },
  imageObservations: [], diagnostics: [],
  tokenLifetimeSeconds: 300, checks: {}, observations: [], cleanup: { passed: false } };
let phase = 'preconditions', subphase = 'none', ownedRoot, browser, pool, callbackServer;
let diagnosticIssuerOrigin, readOwnedProfileDiagnostics;
let consumerLoginAttempt = 0, platformLoginAttempt = 0;
const containers = [], contexts = [], pulled = [], secrets = new Set(), callbacks = new Map();
const ownerLabel = 'accesslobby.mixed-profile.owner';
const owner = 'ci-mixed-' + randomBytes(10).toString('hex');
let baselineImages = [], baselineContainers = [], baselineReferences = [];
const baselineImageReferences = new Map();
const baselineReferenceIds = new Map();
const baselinePreservationArchives = new Set();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async deadline => { while (Date.now() < deadline) await sleep(Math.min(1000, deadline - Date.now())); };
function command(args, options = {}) {
  try { return execFileSync('docker', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim(); }
  catch { throw new Error('owned_docker_operation_failed'); }
}
function inspectImage(reference) {
  let raw;
  try { raw = execFileSync('docker', ['image', 'inspect', reference], { encoding: 'utf8', timeout: 30000,
    maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) {
    if (error.status === 1 && /No such image:/.test(String(error.stderr))) return null;
    throw new Error('owned_image_inspection_unavailable');
  }
  const entries = JSON.parse(raw); assert.equal(entries.length, 1); return entries[0];
}
function git(...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
function envFile(name, fields) {
  const path = join(ownedRoot, name + '.env');
  const content = Object.entries(fields).map(([key, value]) => {
    assert(/^[A-Z][A-Z0-9_]*$/.test(key) && !/[\r\n]/.test(String(value)));
    return key + '=' + value;
  }).join('\n') + '\n';
  writeFileSync(path, content, { mode: 0o600 }); return path;
}
async function freePort() {
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
function runContainer(role, image, args, env) {
  const name = owner + '-' + role;
  // Record before attempting creation, so a partially successful Docker call is cleaned.
  containers.push(name);
  command(['run', '-d', '--name', name, '--label', ownerLabel + '=' + owner, '--network', 'host',
    ...(env ? ['--env-file', envFile(role, env)] : []), ...args.before, image, ...args.after]);
  return name;
}
async function ready(url, name, seconds = 90) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    assert.equal(command(['inspect', '--format', '{{.State.Running}}', name]), 'true');
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); if (r.ok) return r; } catch {}
    await sleep(500);
  }
  throw new Error('owned_runtime_readiness_timeout');
}
function addSecrets(...values) { for (const value of values) if (typeof value === 'string' && value.length > 3) secrets.add(value); }
function failureCategory(error) {
  if (error?.code === 'MIXED_LOGOUT_WAIT_TIMEOUT') return 'logout_wait_timeout';
  const codes = new Set(['ERR_JWT_CLAIM_VALIDATION_FAILED', 'ERR_JWT_EXPIRED', 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
    'ERR_JWKS_NO_MATCHING_KEY', 'ERR_JOSE_ALG_NOT_ALLOWED', 'ERR_JWS_INVALID']);
  if (codes.has(error?.code)) return error.code;
  if (error?.name === 'AssertionError') return 'assertion_failed';
  if (error?.name === 'TimeoutError') return 'browser_timeout';
  if (error?.name === 'AbortError') return 'bounded_operation_timeout';
  return 'fixture_prerequisite_or_runtime_failure';
}
function noteDiagnostic(value) {
  // Call sites supply only fixed category words, booleans and bounded numbers.
  // Never accept arbitrary exception messages, token claims, URLs or page text.
  if (report.diagnostics.length < 80) report.diagnostics.push(value);
}
async function notePage(page, operation, attempt, stage, status = null) {
  const visible = async locator => { try { return await locator.isVisible(); } catch { return false; } };
  let pageCategory = 'unavailable';
  try {
    const current = new URL(page.url());
    if (current.origin === diagnosticIssuerOrigin) {
      if (current.pathname.includes('/login-actions/required-action')) pageCategory = 'native_required_action';
      else if (current.pathname.includes('/login-actions/authenticate')) pageCategory = 'native_authentication';
      else if (current.pathname.includes('/protocol/openid-connect/auth')) pageCategory = 'native_authorization';
      else pageCategory = 'native_other';
    } else if (current.pathname === '/account-choice') pageCategory = 'consumer_account_choice';
    else if (current.pathname === '/callback') pageCategory = 'owned_callback';
    else if (current.pathname === '/') pageCategory = 'owned_home';
    else pageCategory = 'other';
  } catch {}
  noteDiagnostic({ operation, attempt, stage, pageCategory,
    documentStatus: Number.isSafeInteger(status) && status >= 100 && status <= 599 ? status : null,
    usernameVisible: await visible(page.locator('input[name="username"]')),
    passwordVisible: await visible(page.locator('input[name="password"]')),
    nativeLoginSubmitVisible: await visible(page.locator('#kc-login')),
    nativeProfileFormVisible: await visible(page.locator('#kc-update-profile-form')),
    nativeRegistrationProfileFormVisible: await visible(page.locator('#kc-register-form')),
    accountChoiceVisible: await visible(page.getByRole('button', { name: 'Create my account for this app', exact: true })),
    authenticatedHeadingVisible: await visible(page.getByRole('heading', { name: 'You are signed into the reference app', exact: true })),
    consumerFailureHeadingVisible: await visible(page.getByRole('heading', { name: 'The sign-in service is temporarily unavailable', exact: true })),
    nativeProfileHeadingVisible: await visible(page.getByRole('heading', { name: /^(?:Update account information|Update your account|Update profile)$/ })) });
}
async function nativeContext() {
  const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context); return context;
}
async function document(context, origin, path = '/') {
  const r = await context.request.get(origin + path, { timeout: 12000 });
  const text = await r.text();
  return { status: r.status(), signedIn: text.includes('You are signed into the reference app'),
    protected: text.includes('<h1>Protected resource</h1>'),
    localDenied: text.includes('This app has not given you access'), text };
}
function sessionCookie(cookies, origin) {
  const host = new URL(origin).hostname;
  return cookies.find(c => c.name === 'ref-session' && c.domain.replace(/^\./, '') === host)?.value;
}
async function loginConsumer(context, origin, username, password) {
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  const attempt = ++consumerLoginAttempt;
  let documentStatus = null;
  page.on('response', response => { if (response.request().isNavigationRequest() && response.request().frame() === page.mainFrame()) documentStatus = response.status(); });
  try {
    subphase = 'consumer_login_navigation';
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await notePage(page, 'consumer_login', attempt, 'after_navigation', documentStatus);
    if (new URL(page.url()).origin !== origin) {
      subphase = 'consumer_native_username';
      await page.locator('input[name="username"]').fill(username);
      subphase = 'consumer_native_password';
      await page.locator('input[name="password"]').fill(password);
      subphase = 'consumer_native_submit';
      await page.locator('#kc-login').click();
      await notePage(page, 'consumer_login', attempt, 'after_native_submit', documentStatus);
    }
    subphase = 'consumer_callback_return';
    await page.waitForURL(url => url.origin === origin, { timeout: 20000 });
    if (new URL(page.url()).pathname === '/account-choice') {
      subphase = 'consumer_local_account_creation';
      await page.getByRole('button', { name: 'Create my account for this app', exact: true }).click();
      await page.waitForURL(origin + '/');
    }
    subphase = 'consumer_authenticated_home';
    const r = await document(context, origin);
    noteDiagnostic({ operation: 'consumer_login', attempt, stage: 'home_readback', documentStatus: r.status, authenticatedHeadingPresent: r.signedIn });
    assert.equal(r.status, 200); assert(r.signedIn);
    subphase = 'consumer_local_identity_rows';
    const ids = await page.locator('.identifier-row .code').allTextContents();
    noteDiagnostic({ operation: 'consumer_login', attempt, stage: 'identity_rows', rowCount: Math.min(ids.length, 100) });
    assert.equal(ids.length, 2); addSecrets(...ids);
    subphase = 'consumer_session_cookie';
    const cookie = sessionCookie(await context.cookies(origin), origin); assert(cookie); addSecrets(cookie);
    return { person: ids[0], local: ids[1], cookie };
  } catch (error) {
    await notePage(page, 'consumer_login', attempt, 'failure', documentStatus);
    throw error;
  } finally { await page.close(); }
}
async function deniedConsumer(context, origin, username, password) {
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  const statuses = [];
  page.on('response', r => { const u = new URL(r.url()); if (u.origin === origin && u.pathname === '/callback') statuses.push(r.status()); });
  try {
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.locator('input[name="username"]').fill(username);
    await page.locator('input[name="password"]').fill(password);
    await page.locator('#kc-login').click();
    await page.waitForURL(url => url.origin === origin && url.pathname === '/callback');
    await page.getByRole('heading', { name: 'The sign-in service is temporarily unavailable', exact: true }).waitFor();
    assert.deepEqual(statuses, [502]);
    assert.equal(sessionCookie(await context.cookies(origin), origin), undefined);
    assert.equal(await page.getByRole('button', { name: 'Create my account for this app', exact: true }).count(), 0);
    return { callbackStatus: 502, sessionCreated: false, accountChoiceReached: false };
  } finally { await page.close(); }
}
async function postLogout(context, origin, scope) {
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  let documentStatus = null;
  page.on('response', response => { if (response.request().isNavigationRequest() && response.request().frame() === page.mainFrame()) documentStatus = response.status(); });
  async function logoutFacts(stage, retain = true) {
    const visible = async locator => { try { return await locator.isVisible(); } catch { return false; } };
    let pageCategory = 'unavailable', sharedLogoutUnavailable = false;
    try {
      const current = new URL(page.url());
      if (current.origin === origin) {
        sharedLogoutUnavailable = current.searchParams.get('error') === 'shared_logout_unavailable';
        pageCategory = current.pathname === '/' ? (sharedLogoutUnavailable ? 'owned_logout_error' : 'owned_root') : 'owned_other';
      } else if (current.origin === diagnosticIssuerOrigin) {
        pageCategory = current.pathname.endsWith('/protocol/openid-connect/logout') ? 'native_logout' : 'native_other';
      } else pageCategory = 'other';
    } catch {}
    const nativeErrorVisible = await visible(page.locator('#kc-error-message'));
    if (nativeErrorVisible && ['native_logout', 'native_other'].includes(pageCategory)) pageCategory = 'native_error';
    let confirmationCount = 0;
    try { confirmationCount = Math.min(await page.locator('#kc-logout').count(), 100); } catch {}
    const facts = { operation: 'consumer_logout', scope, stage, pageCategory,
      documentStatus: Number.isSafeInteger(documentStatus) && documentStatus >= 100 && documentStatus <= 599 ? documentStatus : null,
      confirmationCount, confirmationVisible: await visible(page.locator('#kc-logout')),
      signedOutHeadingVisible: await visible(page.getByRole('heading', { name: 'Sign in to the reference app', exact: true })),
      nativeErrorVisible, sharedLogoutUnavailable };
    if (retain) noteDiagnostic(facts); return facts;
  }
  async function waitLogoutBoundary(allowConfirmation) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const facts = await logoutFacts('boundary_poll', false);
      if (facts.sharedLogoutUnavailable || facts.nativeErrorVisible) {
        await logoutFacts('error_boundary'); throw new Error('owned_logout_error_boundary');
      }
      if (facts.pageCategory === 'owned_root' && facts.signedOutHeadingVisible) {
        await logoutFacts('genuine_app_root_return'); return 'app_root';
      }
      if (allowConfirmation && facts.pageCategory === 'native_logout' && facts.confirmationCount === 1 && facts.confirmationVisible) {
        await logoutFacts('native_confirmation_ready'); return 'native_confirmation';
      }
      await sleep(100);
    }
    await logoutFacts('boundary_timeout');
    const error = new Error('bounded_logout_boundary_timeout'); error.code = 'MIXED_LOGOUT_WAIT_TIMEOUT'; throw error;
  }
  try {
    subphase = 'logout_open_authenticated_home';
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    subphase = 'logout_submit_selected_scope';
    await page.getByRole('button', { name: scope === 'all' ? 'Sign out of AccessLobby and supported apps' : 'Sign out of this app', exact: true }).click();
    await logoutFacts('after_local_submit');
    subphase = 'logout_wait_native_confirmation_or_app_return';
    const boundary = await waitLogoutBoundary(scope === 'all');
    if (boundary === 'native_confirmation') {
      subphase = 'logout_submit_genuine_native_confirmation';
      await page.locator('#kc-logout').click();
      await logoutFacts('after_native_confirmation_submit');
      subphase = 'logout_wait_final_app_return';
      await waitLogoutBoundary(false);
    }
    subphase = 'logout_session_cookie_cleared';
    assert.equal(sessionCookie(await context.cookies(origin), origin), undefined);
  } catch (error) {
    await logoutFacts('failure'); throw error;
  } finally { await page.close(); }
}

try {
  assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.platform, 'linux');
  assert(isAbsolute(process.env.RUNNER_TEMP ?? '') && existsSync(process.env.RUNNER_TEMP));
  const allowed = new Set(['.github/workflows/mixed-profile-native.yml', 'infra/scripts/mixed-profile-native.mjs']);
  assert(git('diff', '--name-only', source, 'HEAD').split('\n').every(p => allowed.has(p)));
  report.diagnosticSource = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', source + '^{tree}'), 'ac7887ce27b74dcfedb0af86b768874c6a002708');
  const legacyManifest = 'docs/releases/operator-round4-staging-2026-11-28.json';
  const selectedManifest = 'docs/releases/production-readiness-selected-2026-11-28.json';
  const release = JSON.parse(git('show', source + ':' + legacyManifest));
  assert.equal(release.sourceSha, apiSource); assert.equal(release.promoteImages.api, images.api);
  assert.equal(release.publication.conclusion, 'success'); assert.equal(release.publication.checkoutShaVerified, apiSource);
  const selected = JSON.parse(git('show', publicationEvidenceSource + ':' + selectedManifest));
  assert.equal(selected.source, source); assert.equal(selected.tree, 'ac7887ce27b74dcfedb0af86b768874c6a002708');
  assert.equal(selected.published.disposableConsumer, images.consumer);
  assert.equal(selected.publishedIdentityModels['reference-consumer'].publishedReference, images.consumer);
  assert.equal(selected.publicationRun, 46247771356); assert.equal(selected.publicationAttempt, 2);
  assert.equal(selected.publicationJob, 141302614163);
  report.sourceBindings = { api: { manifestCommit: source, path: legacyManifest,
    gitBlobSha1: git('rev-parse', source + ':' + legacyManifest), sourceSha: apiSource, publishedReference: images.api },
  consumer: { manifestCommit: publicationEvidenceSource, path: selectedManifest,
    gitBlobSha1: git('rev-parse', publicationEvidenceSource + ':' + selectedManifest), sourceSha: source,
    publishedReference: images.consumer, publicationRun: selected.publicationRun,
    publicationAttempt: selected.publicationAttempt, publicationJob: selected.publicationJob } };
  assert(git('show', source + ':.github/workflows/ci.yml').includes(images.iam));
  const baselinePeerSource = git('show', apiSource + ':apps/api/src/peer-sessions.ts');
  assert(baselinePeerSource.includes('checkAfterSeconds: 30, offlineGraceSeconds: 90'));
  assert(!git('status', '--porcelain', '--untracked-files=no'));
  ownedRoot = mkdtempSync(join(resolve(process.env.RUNNER_TEMP), owner + '-')); chmodSync(ownedRoot, 0o700);
  baselineImages = [...new Set(command(['image', 'ls', '--quiet', '--no-trunc']).split('\n').filter(Boolean))];
  baselineContainers = command(['ps', '-aq', '--no-trunc']).split('\n').filter(Boolean);
  for (const id of baselineImages) {
    const entry = inspectImage(id); assert(entry);
    const refs = [...new Set([...(entry.RepoTags ?? []), ...(entry.RepoDigests ?? [])])];
    baselineImageReferences.set(id, refs); baselineReferences.push(...refs);
    for (const ref of refs) baselineReferenceIds.set(ref, entry.Id);
  }
  baselineReferences = [...new Set(baselineReferences)];
  // Record every intended reference before any pull. ID-cache membership is
  // deliberately separate from whether this exact reference already existed.
  for (const [role, image] of Object.entries(images)) {
    const before = inspectImage(image);
    const existed = Boolean(before);
    if (existed && !baselineReferences.includes(image)) baselineReferences.push(image);
    if (existed) baselineReferenceIds.set(image, before.Id);
    pulled.push({ role, image, baselineReference: existed, attempted: false });
  }
  phase = 'immutable_image_pull';
  const auth = join(ownedRoot, 'registry'); mkdirSync(auth, { mode: 0o700 });
  try {
    assert(process.env.MIXED_REGISTRY_TOKEN && process.env.MIXED_REGISTRY_USER);
    command(['--config', auth, 'login', 'ghcr.io', '--username', process.env.MIXED_REGISTRY_USER, '--password-stdin'],
      { input: process.env.MIXED_REGISTRY_TOKEN + '\n' });
    for (const intended of pulled) {
      const { role, image } = intended; intended.attempted = true;
      // Preserve an already existing mutable PG version tag. Its actual
      // binary version is checked below; application references are immutable.
      const keepExistingPgTag = role === 'postgres' && intended.baselineReference;
      if (!keepExistingPgTag) command(['--config', auth, 'pull', '--platform', 'linux/amd64', image]);
      const entry = inspectImage(image); assert(entry);
      assert.equal(entry.Os, 'linux'); assert.equal(entry.Architecture, 'amd64');
      if (role !== 'postgres') assert(entry.RepoDigests.includes(image));
      const expectedSource = role === 'api' ? apiSource : role === 'consumer' ? source : null;
      const revision = entry.Config?.Labels?.['org.opencontainers.image.revision'];
      if (expectedSource && revision !== undefined) assert.equal(revision, expectedSource);
      report.imageObservations.push({ role, reference: image, dockerInspectImageId: entry.Id,
        imageIdInterpretation: 'docker_reported_opaque_identity_not_asserted_config_digest', os: entry.Os, architecture: entry.Architecture,
        sourceRevisionLabelPresent: typeof revision === 'string',
        sourceRevisionLabelChecked: Boolean(expectedSource && revision !== undefined), existingPgVersionTagPreserved: keepExistingPgTag,
        sourceProvenance: expectedSource ? 'immutable_release_manifest_binding' : 'pinned_baseline_and_native_version_readback' });
    }
  } finally { rmSync(auth, { recursive: true, force: true }); delete process.env.MIXED_REGISTRY_TOKEN; }
  report.checks.exactImmutableApplicationImagesAndRegistryCredentialRemoval = !existsSync(auth);
  const [pgPort, iamPort, apiPort, mainPort, peerPort] = await Promise.all(Array.from({ length: 5 }, () => freePort()));
  assert.equal(new Set([pgPort, iamPort, apiPort, mainPort, peerPort]).size, 5);
  const apiOrigin = 'http://127.0.0.1:' + apiPort;
  const mainOrigin = 'http://localhost:' + mainPort, peerOrigin = 'http://127.0.0.1:' + peerPort;
  const issuer = 'http://localhost:' + iamPort + '/realms/accesslobby-first-party';
  diagnosticIssuerOrigin = new URL(issuer).origin;
  const iamBase = 'http://127.0.0.1:' + iamPort;
  const password = randomBytes(28).toString('base64url'), adminPassword = randomBytes(28).toString('base64url');
  const subject = randomUUID(), deniedSubject = randomUUID(), person = randomUUID(), deniedPerson = randomUUID();
  const username = 'ci-mixed-' + randomBytes(5).toString('hex'), deniedUsername = 'ci-denied-' + randomBytes(5).toString('hex');
  addSecrets(password, adminPassword, subject, deniedSubject, person, deniedPerson, username, deniedUsername);
  const mainClient = 'ci-mixed-main', peerClient = 'ci-mixed-peer';
  callbackServer = createServer((request, response) => {
    const u = new URL(request.url, 'http://localhost');
    const pending = callbacks.get(u.searchParams.get('state'));
    if (request.method !== 'GET' || u.pathname !== '/callback' || !pending || !u.searchParams.get('code') || u.searchParams.has('error')) {
      response.writeHead(400, { 'cache-control': 'no-store' }); return response.end('Owned callback refused');
    }
    pending.code = u.searchParams.get('code'); addSecrets(pending.code);
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end('<p>Owned native callback completed</p>');
  });
  callbackServer.listen(0, '127.0.0.1'); await once(callbackServer, 'listening');
  const platformCallback = 'http://localhost:' + callbackServer.address().port + '/callback';
  const realm = JSON.parse(git('show', apiSource + ':infra/keycloak/realm.template.json'));
  realm.accessTokenLifespan = 300;
  realm.users = [{ id: subject, username, enabled: true, firstName: 'Mixed', lastName: 'Main Fixture',
    email: username + '@mixed-fixture.invalid', emailVerified: false, credentials: [{ type: 'password', value: password, temporary: false }] },
    { id: deniedSubject, username: deniedUsername, enabled: true, firstName: 'Mixed', lastName: 'Denial Fixture',
      email: deniedUsername + '@mixed-fixture.invalid', emailVerified: false, credentials: [{ type: 'password', value: password, temporary: false }] }];
  const platform = realm.clients.find(c => c.clientId === 'accesslobby-web');
  platform.redirectUris = [platformCallback]; platform.webOrigins = [new URL(platformCallback).origin];
  platform.attributes['post.logout.redirect.uris'] = new URL(platformCallback).origin + '/';
  platform.attributes['backchannel.logout.url'] = apiOrigin + '/v1/backchannel-logout';
  function nativeClient(clientId, origin) {
    return { clientId, enabled: true, protocol: 'openid-connect', publicClient: true, standardFlowEnabled: true,
      implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      redirectUris: [origin + '/callback'], webOrigins: [origin],
      attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': origin + '/',
        'backchannel.logout.url': origin + '/backchannel-logout', 'backchannel.logout.session.required': 'true' },
      protocolMappers: [{ name: 'accesslobby-api-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
        config: { 'included.client.audience': 'accesslobby-api', 'access.token.claim': 'true', 'id.token.claim': 'false' } }] };
  }
  realm.clients.push(nativeClient(mainClient, mainOrigin), nativeClient(peerClient, peerOrigin));
  const importPath = join(ownedRoot, 'realm'); mkdirSync(importPath, { mode: 0o755 });
  writeFileSync(join(importPath, 'accesslobby-first-party-realm.json'), JSON.stringify(realm), { mode: 0o644 });
  const pgPassword = randomBytes(28).toString('base64url'); addSecrets(pgPassword);
  phase = 'native_runtime_start';
  const pg = runContainer('pg', images.postgres, { before: [], after: ['postgres', '-c', 'listen_addresses=127.0.0.1', '-c', 'port=' + pgPort] },
    { POSTGRES_USER: 'accesslobby', POSTGRES_PASSWORD: pgPassword, POSTGRES_DB: 'mixed_fixture' });
  for (let i = 0; i < 90; i++) {
    try { command(['exec', pg, 'pg_isready', '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'accesslobby']); break; } catch { if (i === 89) throw new Error('owned_pg_not_ready'); await sleep(500); }
  }
  assert.match(command(['exec', pg, 'postgres', '--version']), /^postgres \(PostgreSQL\) 17\.11(?: |$)/);
  const db = 'postgres://accesslobby:' + pgPassword + '@127.0.0.1:' + pgPort + '/mixed_fixture';
  const iam = runContainer('iam', images.iam, { before: ['-v', importPath + ':/opt/keycloak/data/import:ro'],
    after: ['start-dev', '--import-realm', '--http-host=127.0.0.1', '--http-port=' + iamPort] },
    { KC_BOOTSTRAP_ADMIN_USERNAME: 'ci-mixed-admin', KC_BOOTSTRAP_ADMIN_PASSWORD: adminPassword, KC_HOSTNAME: 'http://localhost:' + iamPort });
  await ready(issuer + '/.well-known/openid-configuration', iam, 120);
  let adminAccess, adminExpiry = 0;
  async function admin(path, init = {}) {
    if (Date.now() >= adminExpiry) {
      const r = await fetch(iamBase + '/realms/master/protocol/openid-connect/token', { method: 'POST',
        body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'ci-mixed-admin', password: adminPassword }), signal: AbortSignal.timeout(8000) });
      assert.equal(r.status, 200); const t = await r.json(); adminAccess = t.access_token; addSecrets(adminAccess); adminExpiry = Date.now() + Math.min(30, t.expires_in - 5) * 1000;
    }
    const r = await fetch(iamBase + path, { ...init, headers: { authorization: 'Bearer ' + adminAccess,
      ...(init.body ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(8000) });
    assert(r.ok); return r.status === 204 ? null : r.json();
  }
  assert.equal((await admin('/admin/serverinfo')).systemInfo.version, '26.7.4');
  assert.equal((await admin('/admin/realms/accesslobby-first-party')).accessTokenLifespan, 300);
  readOwnedProfileDiagnostics = async stage => {
    for (const [role, ownedSubject, ownedUsername] of [['main', subject, username], ['denial', deniedSubject, deniedUsername]]) {
      const user = await admin('/admin/realms/accesslobby-first-party/users/' + ownedSubject);
      const actions = Array.isArray(user.requiredActions) ? user.requiredActions : [];
      noteDiagnostic({ operation: 'owned_iam_profile', stage, role,
        ownedUserMatched: user.id === ownedSubject && user.username === ownedUsername, enabled: user.enabled === true,
        emailPresent: typeof user.email === 'string' && user.email.length > 0,
        firstNamePresent: typeof user.firstName === 'string' && user.firstName.length > 0,
        lastNamePresent: typeof user.lastName === 'string' && user.lastName.length > 0,
        verifyProfileActionAssigned: actions.includes('VERIFY_PROFILE'), verifyEmailActionAssigned: actions.includes('VERIFY_EMAIL'),
        updatePasswordActionAssigned: actions.includes('UPDATE_PASSWORD'), requiredActionCount: Math.min(actions.length, 100) });
    }
  };
  await readOwnedProfileDiagnostics('before_native_login');
  const apiEnv = { DATABASE_URL: db, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api',
    ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: String(apiPort) };
  const migrationName = owner + '-migration'; containers.push(migrationName);
  command(['run', '--rm', '--name', migrationName, '--label', ownerLabel + '=' + owner, '--network', 'host', '--env-file', envFile('migration', apiEnv),
    '--entrypoint', 'node', images.api, 'dist/migrate.js']);
  pool = new Pool({ connectionString: db, max: 5 });
  const versions = (await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(r => r.version);
  assert.deepEqual(versions.map(v => v.slice(0, 3)), ['001','002','003','004','005','006','009','010','011','012','013','014','015','016','017']);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [person, deniedPerson]);
  await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3),($1,$4,$5)', [issuer, subject, person, deniedSubject, deniedPerson]);
  const apps = {};
  for (const [client, origin] of [[mainClient, mainOrigin], [peerClient, peerOrigin]]) {
    const id = randomUUID(); apps[client] = id;
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,backchannel_logout_uri,
      visibility,admission,trust_class,status,activated_at,origin_challenge,origin_verified_at,origin_verified_host,review_reference)
      VALUES($1,$2,'ISOLATED SEEDED MIXED FIXTURE',$3,$4,$5,$6,'hidden','grant_required','first_party','active',clock_timestamp(),$7,clock_timestamp(),'localhost','ISOLATED-SEEDED-NOT-ACTIVATION')`,
    [id, client, person, origin + '/callback', origin + '/', origin + '/backchannel-logout', randomBytes(24).toString('base64url')]);
    await pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$2)", [id, person]);
  }
  const api = runContainer('api', images.api, { before: [], after: [] }, apiEnv);
  const apiHealth = await (await ready(apiOrigin + '/health/ready', api)).json();
  assert.equal(apiHealth.status, 'ready');
  report.apiHealth = { status: 'ready', gitShaOverrideSupplied: false,
    reportedVersion: typeof apiHealth.version === 'string' && /^(?:local|[0-9a-f]{40})$/.test(apiHealth.version) ? apiHealth.version : 'other',
    healthVersionIsIndependentSourceProof: false };
  for (const [role, clientId, origin, port, localGrant] of [['main', mainClient, mainOrigin, mainPort, person], ['peer', peerClient, peerOrigin, peerPort, '']]) {
    const name = runContainer(role, images.consumer, { before: [], after: [] }, { PORT: String(port), CONSUMER_ORIGIN: origin,
      OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, ACCESSLOBBY_API_URL: apiOrigin, APP_ENTRY_REQUIRED: 'true',
      PUBLIC_REGISTRATION_ENABLED: 'false', GRANTED_PERSON_IDS: localGrant });
    await ready(origin + '/health/ready', name);
  }
  report.checks.realBaselineEngineAndApiWithActualMigrations = true;
  const keys = createRemoteJWKSet(new URL(issuer + '/protocol/openid-connect/certs'));
  browser = await chromium.launch();
  async function platformLogin(context) {
    const attempt = ++platformLoginAttempt;
    const verifier = randomBytes(32).toString('base64url'), state = randomBytes(24).toString('base64url'), nonce = randomBytes(24).toString('base64url');
    addSecrets(verifier, state, nonce); const pending = {}; callbacks.set(state, pending);
    const auth = new URL(issuer + '/protocol/openid-connect/auth');
    auth.search = new URLSearchParams({ client_id: 'accesslobby-web', redirect_uri: platformCallback, response_type: 'code', scope: 'openid profile email',
      state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
    const page = await context.newPage();
    let documentStatus = null;
    page.on('response', response => { if (response.request().isNavigationRequest() && response.request().frame() === page.mainFrame()) documentStatus = response.status(); });
    try {
      subphase = 'platform_authorization_navigation';
      await page.goto(auth.href, { waitUntil: 'domcontentloaded' });
      await notePage(page, 'platform_login', attempt, 'after_navigation', documentStatus);
      if (!pending.code) {
        subphase = 'platform_native_credential_submit';
        await page.locator('input[name="username"]').fill(username); await page.locator('input[name="password"]').fill(password); await page.locator('#kc-login').click();
      }
      subphase = 'platform_callback_return';
      await page.waitForURL(url => url.origin === new URL(platformCallback).origin && url.pathname === '/callback'); assert(pending.code);
      subphase = 'platform_native_code_exchange';
      const r = await fetch(issuer + '/protocol/openid-connect/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code',
        client_id: 'accesslobby-web', redirect_uri: platformCallback, code: pending.code, code_verifier: verifier }), signal: AbortSignal.timeout(8000) });
      noteDiagnostic({ operation: 'platform_login', attempt, stage: 'code_exchange', documentStatus: r.status });
      assert.equal(r.status, 200); const t = await r.json(); addSecrets(t.access_token, t.id_token, t.refresh_token);
      subphase = 'platform_access_signature_audience_validation';
      const access = (await jwtVerify(t.access_token, keys, { issuer, audience: 'accesslobby-api', algorithms: ['RS256'] })).payload;
      subphase = 'platform_identity_signature_audience_validation';
      const identity = (await jwtVerify(t.id_token, keys, { issuer, audience: 'accesslobby-web', algorithms: ['RS256'] })).payload;
      subphase = 'platform_native_claim_binding';
      noteDiagnostic({ operation: 'platform_login', attempt, stage: 'validated_claim_flags', signaturesIssuerAndAudienceValidated: true,
        nativeLifetimeMatchesThreeHundred: access.exp - access.iat === 300, nonceMatches: identity.nonce === nonce,
        accessSidPresent: typeof access.sid === 'string' && access.sid.length > 0,
        identitySidPresent: typeof identity.sid === 'string' && identity.sid.length > 0,
        nativeSidMatches: access.sid === identity.sid, nativeSubjectMatches: access.sub === identity.sub,
        authorizedPartyMatches: access.azp === 'accesslobby-web' });
      assert.equal(access.exp - access.iat, 300); assert.equal(identity.nonce, nonce);
      assert.equal(access.sid, identity.sid); assert.equal(access.sub, identity.sub); assert.equal(access.azp, 'accesslobby-web');
      assert.equal(typeof access.sid, 'string'); addSecrets(access.sid, access.sub);
      return { token: t.access_token, sid: access.sid, expiresAt: access.exp };
    } catch (error) {
      await notePage(page, 'platform_login', attempt, 'failure', documentStatus);
      throw error;
    } finally { callbacks.delete(state); await page.close(); }
  }
  async function apiCall(path, token, expected = 200, body) {
    const r = await fetch(apiOrigin + path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token,
      ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(8000) });
    assert.equal(r.status, expected); assert.equal(r.headers.get('cache-control'), 'no-store'); return r.json();
  }
  async function receiptRows(client, browserSid) {
    return (await pool.query('SELECT console_handle,sid,person_id,created_at,expires_at FROM peer_session_receipts WHERE client_id=$1 AND person_id=$2' +
      (browserSid ? ' AND sid=$3' : '') + ' ORDER BY created_at,console_handle', browserSid ? [client, person, browserSid] : [client, person])).rows;
  }
  phase = 'native_identity_receipt_and_local_policy';
  subphase = 'first_main_context';
  const mainContext = await nativeContext();
  const first = await loginConsumer(mainContext, mainOrigin, username, password);
  subphase = 'first_main_person_binding'; assert.equal(first.person, person);
  const platformActor = await platformLogin(mainContext);
  subphase = 'native_iam_session_inventory_binding';
  const nativeSessions = await admin('/admin/realms/accesslobby-first-party/users/' + subject + '/sessions');
  assert(nativeSessions.some(s => s.id === platformActor.sid));
  subphase = 'first_main_database_receipt_binding';
  let mainRows = await receiptRows(mainClient, platformActor.sid); assert.equal(mainRows.length, 1); assert.equal(mainRows[0].person_id, person);
  const peer = await loginConsumer(mainContext, peerOrigin, username, password);
  subphase = 'peer_person_receipt_binding'; assert.equal(peer.person, person);
  assert.equal((await receiptRows(peerClient, platformActor.sid)).length, 1);
  subphase = 'main_local_resource_granted';
  assert.equal((await document(mainContext, mainOrigin, '/private')).status, 200);
  subphase = 'peer_local_resource_denied';
  const peerDenied = await document(mainContext, peerOrigin, '/private'); assert.equal(peerDenied.status, 403); assert(peerDenied.localDenied);
  await postLogout(mainContext, mainOrigin, 'current');
  subphase = 'peer_survives_app_only_logout';
  assert.equal((await document(mainContext, peerOrigin, '/private')).status, 403);
  const repeated = await loginConsumer(mainContext, mainOrigin, username, password);
  subphase = 'repeat_main_identity_and_native_receipts';
  assert.equal(repeated.person, first.person); assert.equal(repeated.local, first.local);
  mainRows = await receiptRows(mainClient, platformActor.sid); assert.equal(mainRows.length, 2);
  const controls = await nativeContext(); const control = await loginConsumer(controls, mainOrigin, username, password);
  subphase = 'control_identity_binding';
  assert.equal(control.person, person); assert.equal(control.local, first.local);
  const controlActor = await platformLogin(controls); subphase = 'independent_control_native_sid'; assert.notEqual(controlActor.sid, platformActor.sid);
  const expiryContext = await nativeContext(); const expiryLogin = await loginConsumer(expiryContext, mainOrigin, username, password);
  const expiryActor = await platformLogin(expiryContext);
  subphase = 'expiry_receipt_and_deadline_binding';
  const expiryRows = await receiptRows(mainClient, expiryActor.sid); assert.equal(expiryRows.length, 1);
  const expiryDeadline = expiryRows[0].expires_at.getTime();
  assert(expiryDeadline <= Date.now() + 300000 && expiryDeadline > Date.now() + 285000);
  // The legacy portal client intentionally has no registry row and cannot
  // negotiate receipts here. The actual registered consumer's successful
  // strict callback and native-bound database row are the negotiation proof;
  // no core-client registration, injected envelope or fallback is introduced.
  assert.equal(Number((await pool.query("SELECT count(*) FROM applications WHERE client_id='accesslobby-web'")).rows[0].count), 0);
  report.checks.nativeCodePkceCentralIdentitySidReceiptAndIndependentLocalPolicy = true;
  phase = 'selective_association_ending';
  const groups = await apiCall('/v1/account/sessions', platformActor.token);
  const target = groups.sessions.filter(s => s.clientId === mainClient && s.currentBrowser); assert.equal(target.length, 1);
  assert.equal(target[0].receiptCount, 2);
  const ending = { expectedState: target[0].expectedState };
  const ended = await apiCall('/v1/account/sessions/' + target[0].handle + '/end', platformActor.token, 200, ending);
  assert(ended.ended && ended.changed && ended.receiptCount === 2);
  await sleep(31000);
  assert.equal((await document(mainContext, mainOrigin, '/private')).status, 401);
  assert.equal((await document(mainContext, peerOrigin, '/private')).status, 403);
  assert.equal((await document(controls, mainOrigin, '/private')).status, 200);
  assert(controlActor.expiresAt * 1000 - Date.now() > 150000);
  const fresh = await loginConsumer(mainContext, mainOrigin, username, password); assert.equal(fresh.person, person); assert.equal(fresh.local, first.local);
  const freshRows = await receiptRows(mainClient, platformActor.sid); assert.equal(freshRows.length, 1);
  const retried = await apiCall('/v1/account/sessions/' + target[0].handle + '/end', platformActor.token, 200, ending);
  assert(retried.ended && retried.changed === false);
  await sleep(31000); assert.equal((await document(mainContext, mainOrigin, '/private')).status, 200);
  const history = await apiCall('/v1/account/security-events', platformActor.token);
  assert(history.events.some(e => e.action === 'app_session_ended' && e.clientId === mainClient && e.receiptCount === 2));
  report.checks.selectiveEndingDueOldSessionDenialControlsFreshEntryAndRetry = true;
  phase = 'admission_state_denials';
  for (const mode of ['ungranted', 'revoked', 'expired']) {
    if (mode !== 'ungranted') await pool.query(`INSERT INTO application_grants(application_id,person_id,status,granted_by,expires_at,revoked_at)
      VALUES($1,$2,$3,$4,CASE WHEN $5 THEN clock_timestamp()-interval '1 second' ELSE NULL END,CASE WHEN $3='revoked' THEN clock_timestamp() ELSE NULL END)
      ON CONFLICT(application_id,person_id) DO UPDATE SET status=EXCLUDED.status,expires_at=EXCLUDED.expires_at,revoked_at=EXCLUDED.revoked_at`,
      [apps[mainClient], deniedPerson, mode === 'revoked' ? 'revoked' : 'active', person, mode === 'expired']);
    const denial = await deniedConsumer(await nativeContext(), mainOrigin, deniedUsername, password);
    assert.equal(Number((await pool.query('SELECT count(*) FROM peer_session_receipts WHERE person_id=$1', [deniedPerson])).rows[0].count), 0);
    report.observations.push({ lane: 'admission', state: mode, ...denial, receiptCreated: false });
  }
  report.checks.ungrantedRevokedAndExpiredAdmissionDeniedWithoutSession = true;
  phase = 'native_shared_logout';
  // The independent browser was authenticated separately and remains valid.
  assert(controlActor.expiresAt * 1000 - Date.now() > 120000);
  await postLogout(mainContext, mainOrigin, 'all');
  await sleep(31000);
  assert.equal((await document(mainContext, peerOrigin, '/private')).status, 401);
  assert.equal((await document(controls, mainOrigin, '/private')).status, 200);
  const endedNativeSessions = await admin('/admin/realms/accesslobby-first-party/users/' + subject + '/sessions');
  assert(!endedNativeSessions.some(s => s.id === platformActor.sid));
  assert(endedNativeSessions.some(s => s.id === controlActor.sid));
  report.checks.appOnlyAndNativeSharedLogoutPreserveIndependentBrowser = true;
  phase = 'actual_api_outage_grace_and_recovery';
  // A new genuine native login starts this outage proof; no old authority is repaired.
  const outageContext = await nativeContext(); const outage = await loginConsumer(outageContext, mainOrigin, username, password);
  const outageActor = await platformLogin(outageContext);
  assert.equal(outage.person, person); assert.equal(outage.local, first.local);
  await sleep(31000);
  const beforeRefresh = Date.now(); const baseline = await document(outageContext, mainOrigin); const afterRefresh = Date.now();
  assert.equal(baseline.status, 200); assert(baseline.signedIn);
  command(['stop', '--time', '10', api]);
  await until(afterRefresh + 35000);
  const during = await document(outageContext, mainOrigin); const graceObserved = Date.now();
  assert.equal(during.status, 200); assert(during.signedIn);
  assert(graceObserved - beforeRefresh < 90000);
  const protectedDuring = await document(outageContext, mainOrigin, '/private');
  assert.equal(protectedDuring.status, 503);
  await until(afterRefresh + 91000);
  const closed = await document(outageContext, mainOrigin); const closedObserved = Date.now();
  assert.equal(closed.status, 503);
  assert(closedObserved - afterRefresh >= 90000);
  command(['start', api]); await ready(apiOrigin + '/health/ready', api);
  await sleep(16000);
  const recovered = await document(outageContext, mainOrigin); assert.equal(recovered.status, 200); assert(recovered.signedIn);
  assert.equal(sessionCookie(await outageContext.cookies(mainOrigin), mainOrigin), outage.cookie);
  assert(outageActor.expiresAt * 1000 > Date.now());
  report.observations.push({ lane: 'actual_api_outage', receiptSessionPath: '/', entryRequiredResourcePath: '/private',
    rootSessionGraceOnly: true, protectedResourceStatusDuringGrace: 503, protectedResourceAvailabilityProved: false,
    refreshDurationMs: afterRefresh - beforeRefresh,
    graceResponseStatus: 200, graceObservedAfterRefreshMs: graceObserved - beforeRefresh,
    failClosedStatus: 503, failClosedObservedAfterLatestRefreshMs: closedObserved - afterRefresh,
    recoveredWithoutFreshAuthentication: true, sourceExpectedCheckSeconds: 30, sourceExpectedGraceSeconds: 90,
    responseEnvelopeDirectlyObserved: false });
  report.checks.actualAdvertisedGraceFailsClosedAndRecoversWithinOriginalToken = true;
  phase = 'unaltered_native_expiry';
  assert(Date.now() < expiryDeadline - 6000, 'The before-expiry control must still be live');
  await until(expiryDeadline - 6000);
  assert.equal(sessionCookie(await expiryContext.cookies(mainOrigin), mainOrigin), expiryLogin.cookie);
  const beforeExpiry = await document(expiryContext, mainOrigin, '/private'); const beforeExpiryObserved = Date.now();
  assert.equal(beforeExpiry.status, 200); assert(beforeExpiry.protected);
  assert(beforeExpiryObserved < expiryDeadline && expiryDeadline - beforeExpiryObserved <= 6000);
  assert.equal(sessionCookie(await expiryContext.cookies(mainOrigin), mainOrigin), expiryLogin.cookie);
  await until(expiryDeadline + 1000);
  const expired = await document(expiryContext, mainOrigin, '/private'); assert.equal(expired.status, 401);
  assert.equal(sessionCookie(await expiryContext.cookies(mainOrigin), mainOrigin), expiryLogin.cookie);
  report.observations.push({ lane: 'native_expiry', accessTokenLifetimeSeconds: 300,
    path: '/private', sameCookieBeforeAndAfter: true, protectedStatusBeforeExpiry: 200,
    observedBeforeReceiptExpiryMs: expiryDeadline - beforeExpiryObserved,
    observedAfterReceiptExpiryMs: Date.now() - expiryDeadline, protectedStatusAfterExpiry: 401 });
  report.checks.actualUnshortenedThreeHundredSecondExpiry = true;
  assert.equal((await admin('/admin/realms/accesslobby-first-party')).accessTokenLifespan, 300);
  assert.equal(Number((await pool.query('SELECT count(*) FROM persons')).rows[0].count), 2);
  assert.equal(Number((await pool.query('SELECT count(*) FROM applications')).rows[0].count), 2);
  assert.equal(Object.keys(report.checks).length, 8);
  assert(Object.values(report.checks).every(value => value === true));
  report.passed = true;
} catch (error) {
  report.failurePhase = phase; report.failureSubphase = subphase; report.failureCategory = failureCategory(error);
  report.passed = false; process.exitCode = 1;
  try { await readOwnedProfileDiagnostics?.('after_failure'); } catch { noteDiagnostic({ operation: 'owned_iam_profile', stage: 'after_failure', readbackUnavailable: true }); }
} finally {
  const cleanupErrors = [];
  for (const context of contexts.reverse()) try { await context.close(); } catch { cleanupErrors.push('browser_context'); }
  try { await browser?.close(); } catch { cleanupErrors.push('browser'); }
  try { await pool?.end(); } catch { cleanupErrors.push('pool'); }
  if (callbackServer?.listening) {
    callbackServer.closeAllConnections();
    try { await new Promise(resolve => callbackServer.close(resolve)); } catch { cleanupErrors.push('callback_listener'); }
  }
  for (const name of containers.reverse()) {
    try {
      const exists = command(['ps', '-aq', '--filter', 'name=^/' + name + '$']);
      if (!exists) continue;
      const label = command(['inspect', '--format', '{{index .Config.Labels "' + ownerLabel + '"}}', name]);
      assert.equal(label, owner); command(['rm', '--force', '--volumes', name]);
    } catch { cleanupErrors.push('owned_container'); }
  }
  try { assert.equal(command(['ps', '-aq', '--filter', 'label=' + ownerLabel + '=' + owner]), ''); }
  catch { cleanupErrors.push('container_readback'); }
  for (const [position, entry] of [...pulled].reverse().entries()) {
    if (entry.baselineReference) continue;
    try {
      const current = inspectImage(entry.image);
      if (current) {
        // Removing a newly attached reference can delete a previously cached,
        // untagged image. Save that exact cache object by ID without tags and
        // restore it only if Docker actually removes it with the new ref.
        let cacheArchive;
        if (baselineImages.includes(current.Id) && !(baselineImageReferences.get(current.Id)?.length)) {
          cacheArchive = join(ownedRoot, 'baseline-cache-' + position + '.tar');
          writeFileSync(cacheArchive, '', { mode: 0o600, flag: 'wx' });
          command(['image', 'save', '--output', cacheArchive, current.Id]);
          chmodSync(cacheArchive, 0o600);
          const archiveStat = lstatSync(cacheArchive);
          assert(archiveStat.isFile() && !archiveStat.isSymbolicLink() && (archiveStat.mode & 0o777) === 0o600);
          const manifest = JSON.parse(execFileSync('tar', ['-xOf', cacheArchive, 'manifest.json'],
            { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
          assert.equal(manifest.length, 1); assert(!manifest[0].RepoTags?.length);
          baselinePreservationArchives.add(cacheArchive);
        }
        try { command(['image', 'rm', entry.image]); }
        finally {
          // Docker can remove the image before returning an error or timing
          // out. Always attempt exact baseline restoration on that path too;
          // the original removal error still propagates and fails cleanup.
          if (cacheArchive) {
            if (!inspectImage(current.Id)) command(['image', 'load', '--input', cacheArchive]);
            assert.equal(inspectImage(current.Id)?.Id, current.Id);
            rmSync(cacheArchive); assert(!existsSync(cacheArchive));
            baselinePreservationArchives.delete(cacheArchive);
          }
        }
      }
      assert.equal(inspectImage(entry.image), null);
    } catch { cleanupErrors.push('owned_image_reference'); }
  }
  for (const ref of baselineReferences) try { assert.equal(inspectImage(ref)?.Id, baselineReferenceIds.get(ref)); } catch { cleanupErrors.push('baseline_image_reference'); }
  for (const id of baselineImages) try { command(['image', 'inspect', id]); } catch { cleanupErrors.push('baseline_image'); }
  for (const id of baselineContainers) try { command(['inspect', id]); } catch { cleanupErrors.push('baseline_container'); }
  if (baselinePreservationArchives.size) cleanupErrors.push('baseline_preservation_archive_retained');
  if (ownedRoot && baselinePreservationArchives.size === 0) {
    try {
      assert(lstatSync(ownedRoot).isDirectory() && !lstatSync(ownedRoot).isSymbolicLink());
      const rel = relative(resolve(process.env.RUNNER_TEMP), ownedRoot);
      assert(rel && !rel.startsWith('..' + sep) && !isAbsolute(rel)); rmSync(ownedRoot, { recursive: true }); assert(!existsSync(ownedRoot));
    } catch { cleanupErrors.push('owned_private_directory'); }
  }
  report.cleanup = { passed: cleanupErrors.length === 0, errors: [...new Set(cleanupErrors)],
    protectedBaselinePreservationArchivesRetained: baselinePreservationArchives.size,
    protectedPrivateDirectoryRetained: Boolean(ownedRoot && baselinePreservationArchives.size),
    intendedImageReferencesTrackedBeforePull: pulled.length, newlyIntroducedImageReferences: pulled.filter(e => !e.baselineReference).length,
    newImageReferenceAbsenceVerified: !cleanupErrors.includes('owned_image_reference'),
    actualOwnedContainersRemoved: cleanupErrors.every(e => !e.includes('container')), baselineResourcesPreserved: cleanupErrors.every(e => !e.startsWith('baseline_')) };
  if (!report.cleanup.passed) { report.passed = false; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString();
  // Typed output never includes fixture identities, provider/session values,
  // cookies, tokens, callbacks, private paths, errors or container logs.
  const encoded = JSON.stringify(report, null, 2) + '\n';
  for (const secret of secrets) if (encoded.includes(secret)) throw new Error('mixed_report_private_value_refused');
  writeFileSync(join(output, 'report.json'), encoded);
  console.info(JSON.stringify({ contract: report.contract, passed: report.passed, failurePhase: report.failurePhase ?? null,
    completedChecks: Object.keys(report.checks).length, cleanupPassed: report.cleanup.passed, productionReady: false, liveChanges: false }));
}
