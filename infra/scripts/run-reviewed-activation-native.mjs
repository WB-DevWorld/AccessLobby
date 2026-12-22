/** Isolated actual-image acceptance. Constructor people/roles/reviews are
 * fixtures; native authentication, DNS, worker, readback and cleanup are real. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, chmodSync, lstatSync, existsSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profiles } from './run-reviewed-activation.mjs';
import { withNativeAdminSession, prepareOwnedFullAdminFixture } from './private-native-admin.mjs';
import { POSTGRES_IMAGE, POSTGRES_VERSION } from './postgres-image.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const images = {
  legacy: { api: 'ghcr.io/wb-devworld/accesslobby-api@sha256:0b9f19a0dfe2698308f21b80f2414a64aca30a1e65cf9af6f4512091dd556ada',
    iam: 'ghcr.io/wb-devworld/accesslobby-iam@sha256:e0e92a6697f8d022a8e96dbff6966f272687c32ff8637fa331a0fa8ec984653f' },
  selected: { api: 'ghcr.io/wb-devworld/accesslobby-api@sha256:4507d712e9084725f92e87e8f4f39f870b77f35ab4d39f2c71406a29bc742c7c',
    iam: 'ghcr.io/wb-devworld/accesslobby-iam@sha256:8fbfcd269faf349f54bc04e02eac7b33923c6f22d849fee484cd2fa1e6faa791' },
};
const postgres = POSTGRES_IMAGE;
const owner = 'activation-native-' + randomBytes(8).toString('hex');
const label = 'accesslobby.activation-runner.fixture';
const realm = 'accesslobby-first-party';
const sleep = ms => new Promise(done => setTimeout(done, ms));
let phase = 'arguments', profile, output, outputValidated = false, privateRoot, networkAttempted = false, harness, base, adminPassword, adminUsername;
const containers = [], secrets = new Set(), report = { contract: 'accesslobby.reviewed-activation-native.v1',
  sourceSha: null, profile: null, passed: false, checks: {}, observations: {},
  constructorAuthorityReviewFixtures: true, independentBrowserReviewTested: false,
  realSystemDnsUsed: true, injectedTokenValidatorOrDnsResolver: false,
  runtimeProfile: 'isolated_development_iam_private_docker_network_api_postgresql17',
  liveChanges: false, productionReady: false, cleanup: { passed: false },
  diagnostics: { operation: 'arguments', httpStatus: null, childStatus: null, childPhase: null, childError: null },
  startedAt: new Date().toISOString() };
function command(args, { input, timeout = 120000, allowFailure = false } = {}) {
  // These first Docker verbs are fixed in this program; identifiers, values,
  // error strings and private stdout never become report fields.
  report.diagnostics.operation = args.slice(0, 2).filter(x => /^[a-z-]+$/.test(x)).join('_');
  try { return { status: 0, stdout: execFileSync('docker', args, { cwd: root, input, encoding: 'utf8', timeout,
    maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim() }; }
  catch (error) {
    if (allowFailure && Number.isInteger(error.status)) return { status: error.status, stdout: String(error.stdout ?? '').trim() };
    throw new Error('owned_docker_operation_failed');
  }
}
function git(...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function privateFile(name, value) { const path = join(privateRoot, name); writeFileSync(path, value, { mode: 0o600 }); chmodSync(path, 0o600); return path; }
function envFile(name, values) {
  const text = Object.entries(values).map(([key, value]) => { assert(/^[A-Z][A-Z0-9_]*$/.test(key) && !/[\r\n]/.test(value)); return key + '=' + value; }).join('\n') + '\n';
  return privateFile(name, text);
}
function start(role, image, extra, environment) {
  const name = owner + '-' + role; containers.push(name);
  command(['run', '--pull=never', '-d', '--name', name, '--label', label + '=' + owner, '--network', owner,
    ...(environment ? ['--env-file', envFile(role + '.env', environment)] : []), ...extra.before, image, ...extra.after]); return name;
}
const request = async (url, options = {}) => {
  const path = new URL(url).pathname;
  report.diagnostics.operation = path.endsWith('/token') ? 'native_master_token' : path.endsWith('/logout') ? 'native_master_logout' : 'native_admin_request';
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000) });
  report.diagnostics.httpStatus = response.status;
  return response;
};
async function nativeSession() {
  const response = await request(base + '/realms/master/protocol/openid-connect/token', { method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: adminUsername, password: adminPassword }) });
  assert.equal(response.status, 200); const value = await response.json();
  assert.equal(typeof value.access_token, 'string'); assert.equal(typeof value.refresh_token, 'string');
  secrets.add(value.access_token); secrets.add(value.refresh_token);
  const claims = JSON.parse(Buffer.from(value.access_token.split('.')[1], 'base64url').toString());
  report.observations.nativeAdminTokenShape = { unsignedShapeOnly: true,
    subjectPresent: typeof claims.sub === 'string' && claims.sub.length > 0,
    sessionPresent: typeof claims.sid === 'string' && claims.sid.length > 0,
    issuerMatchesFixture: claims.iss === 'http://localhost:8080/realms/master' };
  secrets.add(claims.sub); secrets.add(claims.sid);
  assert.equal(claims.exp - claims.iat, 60, 'The native master lifespan is observed, never changed');
  return { ...value, claims };
}
async function endNativeSession(value) {
  const response = await request(base + '/realms/master/protocol/openid-connect/logout', { method: 'POST',
    body: new URLSearchParams({ client_id: 'admin-cli', refresh_token: value.refresh_token }) });
  assert.equal(response.status, 204);
}
async function admin(path, init = {}) {
  return withNativeAdminSession({ open: nativeSession, request: (path, options) => request(base + path, options),
    close: endNativeSession }, path, init);
}
function runNode(script, args = [], expectedStatus = 0) {
  const result = command(['exec', '-i', '--user', String(process.getuid()), harness, 'node', script, ...args], { timeout: 180000, allowFailure: true });
  report.diagnostics.childStatus = result.status;
  const value = JSON.parse(result.stdout);
  const knownPhases = ['arguments', 'fixture_people', 'fixture_request_real_dns', 'fixture_independent_review',
    'fixture_authority_drift', 'fixture_state_readback', 'probe_configuration', 'native_owned_refresh',
    'natural_owned_access_age', 'actual_helper_transport_refresh', 'signed_refresh_binding', 'protected_configuration',
    'runtime_byte_pins', 'native_engine_readback', 'existing_job_readback', 'preflight_complete',
    'owned_admin_session', 'private_activation_worker', 'execution_complete'];
  report.diagnostics.childPhase = knownPhases.includes(value.phase) ? value.phase : null;
  const knownErrors = ['runtime_hash_mismatch', 'borrowed_admin_lifetime_insufficient', 'worker_did_not_succeed',
    'engine_profile_mismatch', 'private_runner_unavailable', 'private_iam_request_failed', 'private_iam_response_refused',
    'temporary_client_cleanup_failed', 'owned_admin_session_cleanup_failed', 'activation_readback_failed',
    'admin_refresh_binding_refused', 'admin_refresh_refused', 'job_not_queued', 'job_attempt_changed',
    'serialized_execution_acknowledgement_required'];
  report.diagnostics.childError = knownErrors.includes(value.error) ? value.error : null;
  report.diagnostics.childHttpStatus = Number.isSafeInteger(value.nativeDiagnostics?.httpStatus) ? value.nativeDiagnostics.httpStatus : null;
  assert.equal(result.status, expectedStatus); return value;
}
async function fixtureState(name) { return runNode('/run/operator/seed.mjs', ['inspect', name]); }
async function assertNoTemporaryClients() {
  const list = await admin('/admin/realms/' + realm + '/clients');
  assert.equal(list.filter(x => x.clientId.startsWith('accesslobby-private-provision-')).length, 0);
}
async function saveSession(name, custody) {
  const value = await nativeSession();
  privateFile(name + '.json', JSON.stringify({ contract: 'accesslobby.private-iam-admin-session.v1', access_token: value.access_token,
    ...(custody === 'owned' ? { refresh_token: value.refresh_token } : {}) }));
  return value;
}
function runnerConfig(name, custody, selectedProfile = profile) {
  const value = { contract: 'accesslobby.reviewed-activation-runner.v1', profile: selectedProfile,
    issuer: 'http://localhost:8080/realms/' + realm, internalBase: 'http://iam:8080', apiRoot: '/app/apps/api',
    helperFile: '/app/infra/scripts/private-client-token.mjs', databaseUrlFile: '/run/operator/db-url',
    adminSessionFile: '/run/operator/' + name + '.json', adminSessionCustody: custody, environment: 'isolated-native-fixture' };
  privateFile(name + '-config.json', JSON.stringify(value)); return '/run/operator/' + name + '-config.json';
}
function cli(configFile, jobId, execute = false, expectedStatus = 0, observedAttempt = 0) {
  return runNode('/app/infra/scripts/run-reviewed-activation.mjs', ['--config', configFile, '--job', jobId,
    '--observed-attempt', String(observedAttempt), ...(execute ? ['--execute', '--acknowledge-serialized-execution'] : [])], expectedStatus);
}

const dnsSource = `import dgram from 'node:dgram';import{readFileSync}from'node:fs';
const map=JSON.parse(readFileSync('/run/operator/dns.json'));const server=dgram.createSocket('udp4');
server.on('message',(packet,peer)=>{try{if(packet.length>512||packet.readUInt16BE(4)!==1)return;let at=12,parts=[];
while(packet[at]){const n=packet[at++];if(n>63||at+n>packet.length)return;parts.push(packet.subarray(at,at+n).toString('ascii'));at+=n;}at++;
if(at+4>packet.length)return;const type=packet.readUInt16BE(at),end=at+4,key=parts.join('.').toLowerCase();
const value=type===16?map[key]:null;const header=Buffer.alloc(12);header.writeUInt16BE(packet.readUInt16BE(0),0);header.writeUInt16BE(value?0x8180:0x8183,2);header.writeUInt16BE(1,4);header.writeUInt16BE(value?1:0,6);
let answer=Buffer.alloc(0);if(value){const text=Buffer.from(value);if(text.length>255)return;const prefix=Buffer.alloc(12);prefix.writeUInt16BE(0xc00c,0);prefix.writeUInt16BE(16,2);prefix.writeUInt16BE(1,4);prefix.writeUInt16BE(text.length+1,10);answer=Buffer.concat([prefix,Buffer.from([text.length]),text]);}
server.send(Buffer.concat([header,packet.subarray(12,end),answer]),peer.port,peer.address);}catch{}});server.bind(53,'0.0.0.0');`;

const seedSource = `import{createRequire}from'node:module';import{readFileSync}from'node:fs';
const require=createRequire('/app/apps/api/package.json');const{Pool}=require('pg');const pool=new Pool({connectionString:readFileSync('/run/operator/db-url','utf8'),max:2,connectionTimeoutMillis:5000});pool.on('error',()=>{});
const fixtures=JSON.parse(readFileSync('/run/operator/fixtures.json'));let phase='arguments';
async function main(){const action=process.argv[2],which=process.argv[3];
if(action==='setup'){phase='fixture_people';const{ApplicationStore}=await import('/app/apps/api/dist/applications.js');const{ApplicationReviewStore}=await import('/app/apps/api/dist/application-reviews.js');const{OperatorStore}=await import('/app/apps/api/dist/operators.js');const{manageOperatorRole}=await import('/app/apps/api/dist/manage-operator.js');const{ActivationJobStore}=await import('/app/apps/api/dist/activation-jobs.js');
const apps=new ApplicationStore(pool,[]),operators=new OperatorStore(pool),reviews=new ApplicationReviewStore(pool,operators),jobs=new ActivationJobStore(pool,operators);const result={};
for(const [name,f]of Object.entries(fixtures)){await pool.query("INSERT INTO persons(id,status)SELECT unnest($1::uuid[]),'active'",[[f.owner,f.reviewer,f.requester]]);await manageOperatorRole(pool,f.reviewer,'grant','application_reviewer','native-runner-reviewer');await manageOperatorRole(pool,f.requester,'grant','application_operator','native-runner-requester');
phase='fixture_request_real_dns';const app=await apps.request(f.owner,f.input);await pool.query('UPDATE applications SET origin_challenge=$2 WHERE id=$1',[app.id,f.challenge]);await apps.verifyOrigin(f.owner,app.id);
phase='fixture_independent_review';const detail=await reviews.detail(f.reviewer,app.id);const reference='native-runner-'+name;await reviews.record(f.reviewer,app.id,{decision:'approved',reference,configurationHash:detail.application.configurationHash});const queued=await jobs.enqueue(f.requester,app.id,{configurationHash:detail.application.configurationHash,reviewReference:reference});if(queued.job.status!=='queued'||queued.job.attempt!==0)throw Error();result[name]={jobId:queued.job.id,appId:app.id};}
return{passed:true,fixtures:result};}
const f=fixtures[which];if(!f)throw Error();if(action==='revoke'){phase='fixture_authority_drift';const{manageOperatorRole}=await import('/app/apps/api/dist/manage-operator.js');await manageOperatorRole(pool,f.requester,'revoke','application_operator','native-runner-revoke');return{passed:true};}
if(action==='inspect'){phase='fixture_state_readback';const r=await pool.query("SELECT a.status,a.trust_class,a.activation_job_id IS NOT NULL AS linked,j.status AS job_status,j.attempt,(SELECT count(*)::int FROM application_events e WHERE e.application_id=a.id AND e.action='application.activated') AS activation_events FROM applications a JOIN application_activation_jobs j ON j.application_id=a.id WHERE a.client_id=$1",[f.input.clientId]);if(r.rows.length!==1)throw Error();return{passed:true,state:r.rows[0]};}throw Error();}
main().then(value=>{console.info(JSON.stringify(value));}).catch(()=>{console.info(JSON.stringify({passed:false,phase}));process.exitCode=1;}).finally(()=>pool.end().catch(()=>{process.exitCode=1;}));`;

const refreshProbe = `import{createRequire}from'node:module';import{readFileSync}from'node:fs';import{createAdminSession}from'/app/infra/scripts/run-reviewed-activation.mjs';
const require=createRequire('/app/apps/api/package.json'),jose=require('jose');let phase='probe_configuration',admin,result;
const config=JSON.parse(readFileSync('/run/operator/aged-config.json')),input=JSON.parse(readFileSync('/run/operator/aged.json'));
try{admin=await createAdminSession(config,input,jose);phase='native_owned_refresh';await admin.startExecute();const before=admin.accessToken;const claims=JSON.parse(Buffer.from(before.split('.')[1],'base64url'));
if(claims.exp-claims.iat!==60)throw Error();phase='natural_owned_access_age';while(Date.now()<(claims.exp-15)*1000)await new Promise(r=>setTimeout(r,250));
phase='actual_helper_transport_refresh';const r=await admin.fetchHelper('http://iam:8080/admin/realms/accesslobby-first-party/clients',{headers:{authorization:'Bearer '+before}});if(!r.ok||admin.accessToken===before)throw Error();await r.body?.cancel();
phase='signed_refresh_binding';const keys=jose.createLocalJWKSet(await(await fetch('http://iam:8080/realms/master/protocol/openid-connect/certs')).json());const after=(await jose.jwtVerify(admin.accessToken,keys,{issuer:'http://localhost:8080/realms/master',algorithms:['RS256']})).payload;if(after.sub!==claims.sub||after.sid!==claims.sid||after.exp<=claims.exp)throw Error();result={passed:true,defaultMasterLifetimeSeconds:60,nativeSameSessionRefreshObserved:true,oldAuthorizationSubstitutedByOwnedTransport:true,refreshSignatureVerified:false};
}catch{result={passed:false,phase};}finally{if(admin){try{const cleanup=await admin.cleanupOwnedSession();result.ownedSessionEnded=cleanup.ended;if(!cleanup.ended)result.passed=false;}catch{result.passed=false;result.cleanupFailed=true;}}console.info(JSON.stringify(result));if(!result.passed)process.exitCode=1;}`;

try {
  assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const args = process.argv.slice(2); assert.equal(args.length, 4); assert.equal(args[0], '--profile'); assert.equal(args[2], '--output');
  profile = args[1]; output = args[3]; assert(Object.hasOwn(images, profile)); assert(isAbsolute(output) && !existsSync(output));
  const parent = lstatSync(dirname(output)); assert(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o777) === 0o700);
  for (let path = dirname(output); ; path = dirname(path)) {
    const entry = lstatSync(path); assert(entry.isDirectory() && !entry.isSymbolicLink());
    assert(!(entry.mode & 0o022) || ((entry.mode & 0o1000) && entry.uid === 0));
    if (path === dirname(path)) break;
  }
  assert.equal(resolve(output), output); outputValidated = true;
  assert(isAbsolute(process.env.RUNNER_TEMP ?? '')); report.profile = profile; report.sourceSha = git('rev-parse', 'HEAD');
  report.runtimeImages = { ...images[profile], postgres };
  assert.match(report.sourceSha, /^[a-f0-9]{40}$/);
  for (const ref of Object.values(report.runtimeImages)) {
    const item = JSON.parse(command(['image', 'inspect', ref]).stdout)[0];
    assert.equal(item.Os, 'linux'); assert.equal(item.Architecture, 'amd64');
    // Docker records the digest without the tag that a reference may also carry.
    if (ref.includes('@sha256:')) assert(item.RepoDigests.includes(ref.replace(/:[^:/@]+@/, '@')));
  }
  privateRoot = mkdtempSync(join(process.env.RUNNER_TEMP, owner + '-')); chmodSync(privateRoot, 0o700);
  const toolDir = join(privateRoot, 'tools'); mkdirSync(toolDir, { mode: 0o755 });
  const helperBytes = execFileSync('git', ['show', profiles[profile].helperSource + ':infra/scripts/private-client-token.mjs'], { cwd: root, timeout: 30000 });
  assert.equal(createHash('sha256').update(helperBytes).digest('hex'), profiles[profile].helperSha256);
  writeFileSync(join(toolDir, 'private-client-token.mjs'), helperBytes, { mode: 0o644 });
  writeFileSync(join(toolDir, 'run-reviewed-activation.mjs'), readFileSync(new URL('./run-reviewed-activation.mjs', import.meta.url)), { mode: 0o644 });
  phase = 'actual_compiled_byte_pins';
  const lines = command(['run', '--pull=never', '--rm', '--entrypoint', 'sha256sum', images[profile].api,
    '/app/apps/api/dist/activation-worker.js', '/app/apps/api/dist/provision-app.js']).stdout.split('\n');
  assert.equal(lines[0].split(/\s+/)[0], profiles[profile].workerSha256); assert(profiles[profile].acceptedProvisionerSha256.includes(lines[1].split(/\s+/)[0]));
  report.checks.actualImmutableImageAndCompiledWorkerPins = true;
  phase = 'owned_native_network';
  networkAttempted = true; command(['network', 'create', '--label', label + '=' + owner, owner]);
  const fixtures = {};
  for (const name of ['accepted', 'authority']) {
    const host = 'activation-' + name + '-' + randomBytes(8).toString('hex') + '.runner.invalid';
    const origin = 'https://' + host, challenge = randomBytes(24).toString('base64url');
    const fixture = { owner: randomUUID(), reviewer: randomUUID(), requester: randomUUID(), challenge,
      input: { clientId: 'activation-' + name + '-' + randomBytes(8).toString('hex'), name: 'Owned native activation fixture',
        redirectUri: origin + '/callback', logoutUri: origin + '/signed-out', backchannelLogoutUri: origin + '/backchannel-logout', visibility: 'hidden', admission: 'grant_required' } };
    Object.values(fixture).filter(x => typeof x === 'string').forEach(x => secrets.add(x)); secrets.add(fixture.input.clientId); secrets.add(origin);
    fixtures[name] = fixture;
  }
  const answers = Object.fromEntries(Object.values(fixtures).map(f => ['_accesslobby-verify.' + new URL(f.input.redirectUri).hostname, 'accesslobby-verify=' + f.challenge]));
  privateFile('fixtures.json', JSON.stringify(fixtures)); privateFile('dns.json', JSON.stringify(answers)); privateFile('dns.mjs', dnsSource); privateFile('seed.mjs', seedSource); privateFile('refresh-probe.mjs', refreshProbe);
  const dns = start('dns', images[profile].api, { before: ['--user', '0', '-v', privateRoot + ':/run/operator:ro', '--entrypoint', 'node'], after: ['/run/operator/dns.mjs'] });
  const dnsIp = command(['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', dns]).stdout;
  const pgPassword = randomBytes(24).toString('hex'); secrets.add(pgPassword);
  const pg = start('postgres', postgres, { before: ['--network-alias', 'pg'], after: [] }, { POSTGRES_USER: 'accesslobby', POSTGRES_PASSWORD: pgPassword, POSTGRES_DB: 'native_activation' });
  const pgDeadline = Date.now() + 60000;
  while (true) { const result = command(['exec', pg, 'pg_isready', '-U', 'accesslobby'], { allowFailure: true, timeout: 5000 }); if (result.status === 0) break; assert(Date.now() < pgDeadline); await sleep(500); }
  assert.equal(command(['exec', pg, 'postgres', '--version']).stdout.split(/\s+/)[2], POSTGRES_VERSION);
  report.observations.postgresqlVersion = POSTGRES_VERSION;
  adminUsername = 'activation-admin-' + randomBytes(8).toString('hex'); adminPassword = randomBytes(24).toString('hex'); secrets.add(adminUsername); secrets.add(adminPassword);
  const iam = start('iam', images[profile].iam, { before: ['--network-alias', 'iam'], after: ['start-dev', '--http-host=0.0.0.0', '--http-port=8080'] },
    { KC_BOOTSTRAP_ADMIN_USERNAME: adminUsername, KC_BOOTSTRAP_ADMIN_PASSWORD: adminPassword, KC_HOSTNAME: 'http://localhost:8080' });
  const ip = command(['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', iam]).stdout; base = 'http://' + ip + ':8080';
  phase = 'native_master_authentication';
  let initial; const deadline = Date.now() + 120000;
  while (!initial && Date.now() < deadline) { try { initial = await nativeSession(); } catch { await sleep(500); } }
  assert(initial); await endNativeSession(initial);
  phase = 'owned_full_admin_token_setup';
  report.observations.adminTokenFixture = await prepareOwnedFullAdminFixture({ read: path => admin(path),
    write: (path, value) => admin(path, { method: 'PUT', body: JSON.stringify(value) }) });
  assert(profiles[profile].versions.includes((await admin('/admin/serverinfo')).systemInfo.version));
  await admin('/admin/realms', { method: 'POST', body: JSON.stringify({ realm, enabled: true, sslRequired: 'none', registrationAllowed: false,
    verifyEmail: false, resetPasswordAllowed: false, duplicateEmailsAllowed: false, accessTokenLifespan: 300 }) });
  privateFile('db-url', 'postgres://accesslobby:' + pgPassword + '@pg:5432/native_activation');
  harness = start('runner', images[profile].api, { before: ['--read-only', '--user', String(process.getuid()), '--dns', dnsIp,
    '-v', privateRoot + ':/run/operator:ro', '-v', toolDir + ':/app/infra/scripts:ro', '--entrypoint', 'node'],
    after: ['-e', 'setInterval(()=>{},1000)'] }, { CI: 'true', GITHUB_ACTIONS: 'true' });
  phase = 'native_actual_migrations';
  command(['exec', '-i', '--user', String(process.getuid()), harness, 'node', '--input-type=module', '-'], {
    input: `import{readFileSync}from'node:fs';process.env.DATABASE_URL=readFileSync('/run/operator/db-url','utf8');await import('/app/apps/api/dist/migrate.js');`, timeout: 60000 });
  phase = 'fixture_records_and_real_system_dns';
  const setup = runNode('/run/operator/seed.mjs', ['setup']); assert(setup.passed); const jobs = setup.fixtures;
  await assertNoTemporaryClients(); report.checks.nativeEngineAndConstructorRecordsWithRealDns = true;
  phase = 'read_only_borrowed_preflight';
  const borrowed = await saveSession('borrowed', 'borrowed'), borrowedConfig = runnerConfig('borrowed', 'borrowed');
  const preflight = cli(borrowedConfig, jobs.accepted.jobId); assert(preflight.passed && preflight.mode === 'preflight');
  assert.equal(preflight.attemptCheck, 'read_only_snapshot'); assert.equal(preflight.atomicAttemptFence, false);
  assert.equal(preflight.concurrentWorkersExcludedByTool, false); assert.equal(preflight.serializedExecutionAcknowledged, false);
  const unacknowledged = runNode('/app/infra/scripts/run-reviewed-activation.mjs', ['--config', borrowedConfig,
    '--job', jobs.accepted.jobId, '--observed-attempt', '0', '--execute'], 1);
  assert.equal(unacknowledged.error, 'serialized_execution_acknowledgement_required');
  assert.equal(unacknowledged.activationCommitted, null);
  assert.equal(preflight.jobState, 'queued'); assert.equal(preflight.activationCommitted, false); assert.equal(preflight.borrowedExecutionWindowSufficient, false);
  const insufficient = cli(borrowedConfig, jobs.accepted.jobId, true, 1); assert.equal(insufficient.error, 'borrowed_admin_lifetime_insufficient');
  assert.equal(insufficient.activationCommitted, false); assert.equal(insufficient.adminSessionCleanup.attempted, false);
  await assertNoTemporaryClients(); assert.equal((await fixtureState('accepted')).state.job_status, 'queued'); await endNativeSession(borrowed);
  report.checks.readOnlyPreflightAndShortBorrowedRefusalBeforeWrites = true;
  phase = 'wrong_helper_profile_refusal';
  const wrong = await saveSession('wrong', 'borrowed'); const wrongConfig = runnerConfig('wrong', 'borrowed', profile === 'legacy' ? 'selected' : 'legacy');
  const refused = cli(wrongConfig, jobs.accepted.jobId, true, 1); assert.equal(refused.error, 'runtime_hash_mismatch');
  assert.equal(refused.activationCommitted, null); await assertNoTemporaryClients(); await endNativeSession(wrong);
  report.checks.wrongHelperRefusedBeforePrivateActivation = true;
  phase = 'real_owned_private_activation';
  await saveSession('owned', 'owned'); const ownedConfig = runnerConfig('owned', 'owned');
  const success = cli(ownedConfig, jobs.accepted.jobId, true); assert(success.passed); assert.equal(success.workerState, 'succeeded');
  assert.equal(success.serializedExecutionAcknowledged, true); assert.equal(success.atomicAttemptFence, false);
  assert.equal(success.concurrentWorkersExcludedByTool, false); assert.equal(success.attemptCheck, 'read_only_snapshot');
  assert.equal(success.activationCommitted, true); assert.equal(success.nativeClientReadbackVerified, true);
  assert.equal(success.scopedCredential.signedLifetimeSeconds, 90);
  assert.equal(success.temporaryClientCleanup.absent, true); assert.equal(success.adminSessionCleanup.ended, true); assert.equal(success.poolClosed, true);
  const state = (await fixtureState('accepted')).state; assert.equal(state.status, 'active'); assert.equal(state.trust_class, 'first_party'); assert.equal(state.linked, true); assert.equal(state.activation_events, 1); assert.equal(state.attempt, 1);
  phase = 'independent_native_client_readback';
  const clients = await admin('/admin/realms/' + realm + '/clients?clientId=' + fixtures.accepted.input.clientId);
  assert.equal(clients.length, 1);
  const client = await admin('/admin/realms/' + realm + '/clients/' + clients[0].id);
  const mappers = await admin('/admin/realms/' + realm + '/clients/' + clients[0].id + '/protocol-mappers/models');
  assert.equal(client.clientId, fixtures.accepted.input.clientId); assert.equal(client.enabled, true);
  assert.equal(client.protocol, 'openid-connect'); assert.equal(client.publicClient, true); assert.equal(client.standardFlowEnabled, true);
  for (const field of ['implicitFlowEnabled', 'directAccessGrantsEnabled', 'serviceAccountsEnabled']) assert.equal(client[field], false);
  assert.deepEqual(client.redirectUris, [fixtures.accepted.input.redirectUri]);
  assert.deepEqual(client.webOrigins, [new URL(fixtures.accepted.input.redirectUri).origin]);
  assert.equal(client.attributes['post.logout.redirect.uris'], fixtures.accepted.input.logoutUri);
  assert.equal(client.attributes['backchannel.logout.url'], fixtures.accepted.input.backchannelLogoutUri);
  assert.equal(client.attributes['backchannel.logout.session.required'], 'true'); assert.equal(client.attributes['pkce.code.challenge.method'], 'S256');
  const audience = mappers.filter(x => x.name === 'accesslobby-api-audience'); assert.equal(audience.length, 1);
  assert.equal(audience[0].protocolMapper, 'oidc-audience-mapper'); assert.equal(audience[0].config['included.client.audience'], 'accesslobby-api');
  assert.equal(audience[0].config['access.token.claim'], 'true'); assert.equal(audience[0].config['id.token.claim'], 'false');
  await assertNoTemporaryClients(); report.checks.realDefaultWorkerDnsIamReadbackAndAtomicRegistryCommit = true;
  report.checks.temporaryClientAndOwnedAdminSessionEnded = true;
  phase = 'prior_success_no_repeat';
  await saveSession('again', 'owned'); const repeated = cli(runnerConfig('again', 'owned'), jobs.accepted.jobId, true);
  assert(repeated.passed); assert.equal(repeated.workerState, 'not_run_already_committed'); assert.equal(repeated.temporaryClientCleanup.attempted, false);
  assert.equal((await fixtureState('accepted')).state.activation_events, 1); await assertNoTemporaryClients(); report.checks.priorSuccessDoesNotRepeatPrivateWorker = true;
  phase = 'current_authority_refusal';
  assert(runNode('/run/operator/seed.mjs', ['revoke', 'authority']).passed); await saveSession('authority', 'owned');
  const rejected = cli(runnerConfig('authority', 'owned'), jobs.authority.jobId, true, 1);
  assert.equal(rejected.activationCommitted, false); assert.equal(rejected.workerState, 'failed'); assert.equal(rejected.temporaryClientCleanup.absent, true); assert.equal(rejected.adminSessionCleanup.ended, true);
  const inactive = (await fixtureState('authority')).state; assert.equal(inactive.status, 'requested'); assert.equal(inactive.trust_class, 'unreviewed'); assert.equal(inactive.job_status, 'failed'); assert.equal(inactive.activation_events, 0);
  await assertNoTemporaryClients(); report.checks.generationChangedAuthorityRefusesWithoutRegistryActivation = true;
  phase = 'naturally_aged_owned_master_refresh';
  await saveSession('aged', 'owned'); runnerConfig('aged', 'owned'); const aged = runNode('/run/operator/refresh-probe.mjs');
  assert(aged.passed && aged.nativeSameSessionRefreshObserved && aged.oldAuthorizationSubstitutedByOwnedTransport && aged.ownedSessionEnded);
  report.checks.nativeSixtySecondMasterRefreshAndLogoutDenial = true;
  report.observations.masterAccessTokenLifetimeSeconds = aged.defaultMasterLifetimeSeconds;
  report.observations.scopedCredentialLifespanSeconds = success.scopedCredential.signedLifetimeSeconds; report.observations.scopedCredentialRefreshEnabled = false;
  report.observations.refreshTokenSignatureClaimedVerified = false;
  assert.equal(Object.keys(report.checks).length, 9); assert(Object.values(report.checks).every(Boolean)); report.passed = true;
} catch (error) {
  report.failure = { phase, category: ['AssertionError', 'AbortError', 'TimeoutError'].includes(error?.name) ? error.name : 'owned_fixture_operation_failed',
    diagnostics: { ...report.diagnostics } };
} finally {
  const failed = [];
  for (const name of containers.reverse()) {
    try {
      const found = command(['ps', '-aq', '--filter', 'name=^/' + name + '$']).stdout; if (!found) continue;
      assert.equal(command(['inspect', '--format', '{{index .Config.Labels "' + label + '"}}', name]).stdout, owner);
      command(['rm', '--force', '--volumes', name]);
    } catch { failed.push('owned_container'); }
  }
  if (containers.length) try { assert.equal(command(['ps', '-aq', '--filter', 'label=' + label + '=' + owner]).stdout, ''); } catch { failed.push('container_readback'); }
  if (networkAttempted) try {
    const found = command(['network', 'ls', '--quiet', '--filter', 'name=^' + owner + '$']).stdout;
    if (found) {
      assert.equal(command(['network', 'inspect', '--format', '{{index .Labels "' + label + '"}}', owner]).stdout, owner);
      command(['network', 'rm', owner]);
    }
    assert.equal(command(['network', 'ls', '--quiet', '--filter', 'label=' + label + '=' + owner]).stdout, '');
  } catch { failed.push('owned_network'); }
  if (privateRoot) try { assert(lstatSync(privateRoot).isDirectory() && !lstatSync(privateRoot).isSymbolicLink()); rmSync(privateRoot, { recursive: true }); assert(!existsSync(privateRoot)); } catch { failed.push('private_inputs'); }
  report.cleanup = { passed: failed.length === 0, failures: [...new Set(failed)], inputImagesModifiedOrRemoved: false };
  report.passed &&= report.cleanup.passed; report.finishedAt = new Date().toISOString();
  let encoded = JSON.stringify(report, null, 2) + '\n';
  if ([...secrets].some(secret => typeof secret === 'string' && secret.length > 3 && encoded.includes(secret))) {
    report.passed = false; encoded = JSON.stringify({ contract: report.contract, passed: false, profile, failure: { phase: 'report', category: 'private_value_refused' }, liveChanges: false, productionReady: false }) + '\n';
  }
  if (outputValidated) try { writeFileSync(output, encoded, { mode: 0o600, flag: 'wx' }); }
  catch { report.passed = false; report.failure = { phase: 'report', category: 'report_write_failed' }; }
  console.info(JSON.stringify({ contract: report.contract, profile, passed: report.passed, failurePhase: report.failure?.phase ?? null, completedChecks: Object.keys(report.checks).length, cleanupPassed: report.cleanup.passed }));
  if (!report.passed) process.exitCode = 1;
}
