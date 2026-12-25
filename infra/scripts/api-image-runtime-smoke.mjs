#!/usr/bin/env node
/** Actual image packaging proof in a disposable hosted CI runner. Creates only
 * its own database/container; never uses a deployment database or IAM account. */
import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POSTGRES_VERSION_NUM } from './postgres-image.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const imageTag = 'accesslobby-api:ci';
const digest = /^sha256:[a-f0-9]{64}$/;
const forbidden = /^(?:esbuild|@esbuild\/.*|tsx|typescript|next|playwright|playwright-core|@playwright\/.*)$/;
const cliRefusals = Object.freeze({
  'manage-operator': 'Operator role change failed; check protected configuration and usage\n',
  'activation-worker': 'Private activation worker failed; inspect protected configuration\n',
  'mail-worker': 'DATABASE_URL (or DATABASE_URL_FILE) is required\n',
  'description-service': 'DATABASE_URL (or DATABASE_URL_FILE) is required\n',
  'external-sign-in-service': 'Sign-in for outside apps is switched off\n',
  'provision-app': 'Usage: provision-app <application-uuid> --plan | --activate-first-party <review-reference>\n',
  'suspend-app': 'Usage: suspend-app <application-uuid> --suspend <reference>\n',
  'invalidate-person-authentication-cli': 'person_authentication_invalidation_failed\n',
  'restore-record-cli': 'restore_record_failed: invalid_restore_options\n'
});
const privateCli = Object.keys(cliRefusals);

export function ciProfile(env, workspace = root) {
  for (const [key, value] of Object.entries({ CI: 'true', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Linux', GITHUB_WORKSPACE: workspace })) {
    assert.equal(env[key], value, 'disposable_hosted_ci_required');
  }
  assert.match(env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/, 'source_required');
  const database = new URL(env.TEST_DATABASE_URL ?? '');
  assert(['postgres:', 'postgresql:'].includes(database.protocol) && ['127.0.0.1', 'localhost'].includes(database.hostname), 'owned_loopback_database_required');
  const temporary = env.RUNNER_TEMP;
  const outside = (parent, child) => { const path = relative(parent, child); return path === '..' || path.startsWith('..' + sep) || isAbsolute(path); };
  assert(typeof temporary === 'string' && isAbsolute(temporary) && realpathSync(temporary) === temporary &&
    outside(workspace, temporary) && outside(temporary, workspace), 'owned_temporary_root_required');
  return { database, temporary };
}

export const inventoryProgram = String.raw`
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
const api = process.argv[1] ?? '/app/apps/api', app = resolve(api, '../..');
const req = createRequire(join(api, 'package.json'));
const names = [], visited = new Set();
function walk(path) {
  if (visited.has(path)) return; visited.add(path);
  for (const entry of readdirSync(path, {withFileTypes:true})) {
    const item = join(path, entry.name);
    if (entry.isDirectory()) walk(item);
    else if (entry.isFile() && entry.name === 'package.json') {
      const value = JSON.parse(readFileSync(item, 'utf8'));
      if (typeof value.name === 'string') names.push(value.name);
    }
  }
}
walk(join(app, 'node_modules'));
const manifest = JSON.parse(readFileSync(join(api, 'package.json'), 'utf8'));
const direct = {};
for (const [name, version] of Object.entries(manifest.dependencies)) {
  let entry = req.resolve(name);
  for (;;) {
    const candidate = join(entry, 'package.json');
    if (existsSync(candidate)) { const value = JSON.parse(readFileSync(candidate, 'utf8')); if(value.name === name) {direct[name] = value.version; break;} }
    const parent = resolve(entry, '..'); if(parent === entry) throw new Error('dependency_manifest_missing'); entry = parent;
  }
}
console.log(JSON.stringify({nodeVersion:process.version,applicationVersion:manifest.version,names:[...new Set(names)].sort(),direct,
  sourcePresent:existsSync(join(api,'src')),testsPresent:existsSync(join(api,'test')),compilerConfigPresent:existsSync(join(api,'tsconfig.json')),
  migrationPresent:existsSync(join(api,'dist/migrate.js')),privateCliPresent:${JSON.stringify(privateCli)}.every(name=>existsSync(join(api,'dist',name+'.js')))}));
`;

export function validateInventory(value, dependencies, applicationVersion) {
  assert.equal(value.nodeVersion, 'v24.24.0');
  assert.equal(value.applicationVersion, applicationVersion);
  assert(Array.isArray(value.names) && value.names.length > 0 && value.names.every(name => typeof name === 'string' && !forbidden.test(name)), 'development_packages_in_runtime');
  assert.deepEqual(value.direct, dependencies, 'production_dependency_versions_differ');
  assert.equal(value.sourcePresent, false); assert.equal(value.testsPresent, false); assert.equal(value.compilerConfigPresent, false);
  assert.equal(value.migrationPresent, true); assert.equal(value.privateCliPresent, true);
}

export function validateCliRefusal(name, value) {
  assert(Object.hasOwn(cliRefusals, name), 'known_private_cli_required');
  assert.equal(value.code, 1, 'private_cli_expected_argument_refusal_required');
  assert.equal(value.stdout, '', 'private_cli_unexpected_output');
  assert.equal(value.stderr, cliRefusals[name], 'private_cli_expected_refusal_required');
}

export async function closedExitCode(child) { const [code] = await once(child, 'close'); return code; }

async function main() {
  let phase = 'preflight', report = { contract: 'accesslobby.api-image-runtime.v1', passed: false, scope: 'owned CI image, isolated PostgreSQL database and synthetic loopback issuer', actualDockerImage: true, liveTested: false, checks: {}, startedAt: new Date().toISOString() };
  let work, admin, database, created = false, server, image, running, failed = false, cleaning = false;
  const containers = [], tag = randomUUID(), databaseName = 'al_image_' + tag.replaceAll('-', '');
  // SEC-004: the migration job writes the API's own role to a fresh volume; the API gets nothing else.
  const roleName = 'al_image_role_' + tag.replaceAll('-', '').slice(0, 12), volume = 'al-api-image-' + tag, keysVolume = volume + '-outside', outsideKeys = '/var/lib/accesslobby/outside-sign-in', credentials = '/var/lib/accesslobby/database';
  let volumeCreated = false, keysVolumeCreated = false;
  const deadline = Date.now() + 210000;
  let commandEnv;
  async function command(args, input, allowFailure = false) {
    const child = spawn('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', '--config', join(work, 'docker'), ...args], { env: commandEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = ''; let excessive = false, timedOut = false;
    const keep = (name, chunk) => { if(name === 'out') stdout += chunk; else stderr += chunk; if(stdout.length + stderr.length > 1048576) { excessive = true; child.kill('SIGKILL'); } };
    child.stdout.on('data', chunk => keep('out', chunk)); child.stderr.on('data', chunk => keep('err', chunk));
    child.stdin.end(input);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, cleaning ? 15000 : Math.max(1, Math.min(30000, deadline-Date.now())));
    let code; try { code = await closedExitCode(child); } finally { clearTimeout(timer); }
    assert(!excessive && (allowFailure || code === 0), 'owned_image_command_refused');
    return { code, stdout, stderr, timedOut };
  }
  const docker = async args => (await command(args)).stdout.trim();
  async function ephemeral(args) {
    const name = 'al-api-image-' + randomUUID(); containers.push(name);
    return await command(['run', '--rm', '--pull', 'never', '--name', name, '--label', 'accesslobby.api-image-fixture='+tag,
      '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '128', '--memory', '512m', '--entrypoint', 'node', image, ...args], undefined, true);
  }
  try {
    assert.equal(process.argv.length, 2, 'arguments_not_allowed');
    const profile = ciProfile(process.env); database = profile.database;
    report.source = process.env.GITHUB_SHA;
    work = mkdtempSync(join(profile.temporary, 'accesslobby-api-image-')); mkdirSync(join(work, 'docker'), {mode:0o700});
    commandEnv = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: work };
    image = await docker(['image', 'inspect', '--format', '{{.Id}}', imageTag]); assert.match(image, digest); report.imageId = image;
    phase = 'runtime_inventory';
    const manifest = JSON.parse(readFileSync(join(root, 'apps/api/package.json'), 'utf8'));
    const inventory = await ephemeral(['--input-type=module', '-e', inventoryProgram]); assert.equal(inventory.code, 0);
    validateInventory(JSON.parse(inventory.stdout), manifest.dependencies, manifest.version); report.checks.productionOnlyRuntimeInventory = true;
    phase = 'private_cli';
    // Name the tool, and a runner-side hang, in the public failure phase (no output is printed).
    for (const name of privateCli) {
      phase = 'private_cli:' + name; const result = await ephemeral(['/app/apps/api/dist/'+name+'.js']);
      if (result.timedOut) phase += ':timeout';
      validateCliRefusal(name, result);
    }
    report.checks.compiledPrivateCliEntrypointsRetained = true;
    const requireApi = createRequire(join(root, 'apps/api/package.json')), { Pool } = requireApi('pg');
    const { SignJWT } = await import(requireApi.resolve('jose'));
    admin = new Pool({connectionString:database.href, connectionTimeoutMillis:5000, query_timeout:10000});
    assert.equal(Number((await admin.query('SHOW server_version_num')).rows[0].server_version_num), POSTGRES_VERSION_NUM);
    phase = 'isolated_migration';
    await admin.query('CREATE DATABASE '+databaseName); created = true;
    const ownedUrl = new URL(database); ownedUrl.pathname = '/'+databaseName;
    const pair = generateKeyPairSync('rsa', {modulusLength:2048}); const key = {...pair.publicKey.export({format:'jwk'}),kid:'owned-api-image',alg:'RS256',use:'sig'};
    server = createServer((req,res) => { res.setHeader('content-type','application/json'); if(req.url === issuerPath+'/.well-known/openid-configuration') res.end(JSON.stringify({issuer,jwks_uri:issuer+'/jwks'})); else if(req.url === issuerPath+'/jwks') res.end(JSON.stringify({keys:[key]})); else {res.statusCode=404;res.end('{}');} });
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    const issuerPath = '/realms/owned-api-image', issuer = 'http://127.0.0.1:'+server.address().port+issuerPath;
    const reserve = createServer(); reserve.listen(0,'127.0.0.1'); await once(reserve,'listening'); const port=reserve.address().port; await new Promise(resolve=>reserve.close(resolve));
    const migrateEnv = join(work,'migrate.env'); writeFileSync(migrateEnv, ['DATABASE_URL='+ownedUrl.href,'RUNTIME_DATABASE_USER='+roleName,'RUNTIME_DATABASE_URL_FILE='+credentials+'/api-url'].join('\n')+'\n',{mode:0o600,flag:'wx'});
    const env = join(work,'runtime.env'); writeFileSync(env, ['DATABASE_URL=','DATABASE_URL_FILE='+credentials+'/api-url','OIDC_ISSUER='+issuer,'OIDC_API_AUDIENCE=accesslobby-api','ALLOWED_CLIENT_IDS=api-image-client','GIT_SHA='+process.env.GITHUB_SHA,'PORT='+port].join('\n')+'\n',{mode:0o600,flag:'wx'});
    await docker(['volume','create','--label','accesslobby.api-image-fixture='+tag,volume]); volumeCreated = true;
    const migrateName = 'al-api-image-'+randomUUID(); containers.push(migrateName);
    const migrated = await command(['run','--rm','--pull','never','--name',migrateName,'--label','accesslobby.api-image-fixture='+tag,'--network','host','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--env-file',migrateEnv,'-v',volume+':'+credentials,image,'node','dist/migrate.js']);
    const migration = JSON.parse(migrated.stdout); assert(migration.files.length>=20);assert.equal(migration.applied,migration.files.length); report.checks.actualImageRunsAllCompiledMigrations = true;
    phase='api_startup'; running='al-api-image-'+randomUUID(); containers.push(running);
    await docker(['run','-d','--pull','never','--name',running,'--label','accesslobby.api-image-fixture='+tag,'--network','host','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','128','--memory','512m','--env-file',env,'-v',volume+':'+credentials+':ro',image]);
    const origin='http://127.0.0.1:'+port; let ready;
    for(let i=0;i<60;i++){try{const r=await fetch(origin+'/health/ready',{signal:AbortSignal.timeout(1000)});if(r.status===200){ready=await r.json();break;}}catch{} await new Promise(resolve=>setTimeout(resolve,250));}
    assert.deepEqual(ready,{status:'ready',version:process.env.GITHUB_SHA});
    const live=await fetch(origin+'/health/live',{signal:AbortSignal.timeout(5000)});assert.deepEqual(await live.json(),{status:'ok',version:process.env.GITHUB_SHA});report.checks.actualImageApiStartupAndReadiness=true;
    assert((await admin.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND usename=$2',[databaseName,roleName])).rows[0].n>0,'api_not_on_its_own_role');
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND usename<>$2',[databaseName,roleName])).rows[0].n,0);report.checks.apiUsesGeneratedLeastPrivilegeRole=true;
    phase='signed_api_identity';
    const token=await new SignJWT({azp:'api-image-client'}).setProtectedHeader({alg:'RS256',kid:key.kid}).setIssuer(issuer).setAudience('accesslobby-api').setSubject('owned-'+tag).setIssuedAt().setExpirationTime('300s').sign(pair.privateKey);
    const me=await fetch(origin+'/v1/me',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});assert.equal(me.status,200);const first=await me.json();
    const second=await fetch(origin+'/v1/me',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});assert.equal(second.status,200);assert.equal((await second.json()).person.id,first.person.id);
    assert.equal((await fetch(origin+'/v1/admin/access',{signal:AbortSignal.timeout(5000)})).status,401);report.checks.actualImageSignedIdentityAndAnonymousAdminDenial=true;
    // Every response, including refusals and unknown routes, hides the framework and refuses sniffing and framing.
    for(const [path,status] of [['/health/live',200],['/v1/admin/access',401],['/not-a-route',404]]){
      const r=await fetch(origin+path,{signal:AbortSignal.timeout(5000)});assert.equal(r.status,status);await r.arrayBuffer();
      assert.equal(r.headers.get('x-powered-by'),null);assert.equal(r.headers.get('x-content-type-options'),'nosniff');
      assert.equal(r.headers.get('x-frame-options'),'DENY');assert.equal(r.headers.get('referrer-policy'),'no-referrer');
      assert.equal(r.headers.get('strict-transport-security'),'max-age=31536000');
      assert.match(r.headers.get('content-security-policy')??'',/default-src 'none'; frame-ancestors 'none'/);
    }
    report.checks.actualImageResponseHardeningHeaders=true;
    // EXT-003: the outside sign-in service from the same image, with the switch on only here. It makes its keys on a
    // fresh volume as uid 1000, answers with its own issuer, and keeps the keys over a restart.
    phase='outside_sign_in';
    const reserveOutside = createServer(); reserveOutside.listen(0,'127.0.0.1'); await once(reserveOutside,'listening'); const outsidePort=reserveOutside.address().port; await new Promise(resolve=>reserveOutside.close(resolve));
    const outsideOrigin='http://127.0.0.1:'+outsidePort, outsideEnv=join(work,'outside.env'), outsideName='al-api-image-'+randomUUID(); containers.push(outsideName);
    writeFileSync(outsideEnv,['OUTSIDE_APPS_ENABLED=true','DATABASE_URL_FILE='+credentials+'/api-url','OUTSIDE_SIGN_IN_ORIGIN='+outsideOrigin,'OIDC_ISSUER='+issuer,'WEB_BASE_URL='+origin,'OUTSIDE_SIGN_IN_KEYS_FILE='+outsideKeys+'/keys.json','PORT='+outsidePort].join('\n')+'\n',{mode:0o600,flag:'wx'});
    await docker(['volume','create','--label','accesslobby.api-image-fixture='+tag,keysVolume]); keysVolumeCreated=true;
    await docker(['run','-d','--pull','never','--name',outsideName,'--label','accesslobby.api-image-fixture='+tag,'--network','host','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','128','--memory','256m','--env-file',outsideEnv,'-v',volume+':'+credentials+':ro','-v',keysVolume+':'+outsideKeys,image,'node','dist/external-sign-in-service.js']);
    const outsideKeyIds=async()=>{for(let i=0;i<80;i++){try{const r=await fetch(outsideOrigin+'/health',{signal:AbortSignal.timeout(1000)});if(r.status===200){const keys=(await (await fetch(outsideOrigin+'/jwks',{signal:AbortSignal.timeout(5000)})).json()).keys;assert(keys.every(key=>key.d===undefined));return keys.map(key=>key.kid);}}catch(error){if(error.code==='ERR_ASSERTION')throw error;}await new Promise(resolve=>setTimeout(resolve,250));}throw new Error('outside_sign_in_not_ready');};
    const firstKeys=await outsideKeyIds();assert.equal(firstKeys.length,2);
    const published=await (await fetch(outsideOrigin+'/.well-known/openid-configuration',{signal:AbortSignal.timeout(5000)})).json();
    assert.equal(published.issuer,outsideOrigin);assert.equal(published.token_endpoint,outsideOrigin+'/token');assert.deepEqual(published.code_challenge_methods_supported,['S256']);
    await docker(['restart',outsideName]);assert.deepEqual(await outsideKeyIds(),firstKeys);report.checks.outsideSignInStartsOnlyWithItsSwitchAndKeepsItsKeys=true;
    assert.equal(await docker(['image','inspect','--format','{{.Id}}',imageTag]),image);report.checks.imageIdentityUnchanged=true;report.passed=true;
  } catch { report.passed=false;report.failure=phase;failed=true; }
  finally {
    cleaning = true;
    for(const name of containers.reverse()) {
      try {
        const found=await command(['container','inspect','--format','{{.Id}} {{index .Config.Labels "accesslobby.api-image-fixture"}}',name],undefined,true);
        if(found.code===0){const [id,label,...extra]=found.stdout.trim().split(' ');assert.match(id,/^[a-f0-9]{64}$/);assert.equal(label,tag);assert.equal(extra.length,0);await docker(['container','rm','--force',id]);
          const absent=await command(['container','inspect',id],undefined,true);assert(absent.code!==0&&/No such (?:object|container)/i.test(absent.stderr),'owned_container_cleanup_unconfirmed');}
        else assert(/No such (?:object|container)/i.test(found.stderr),'owned_container_inspection_unavailable');
      }
      catch {report.passed=false;report.cleanupFailed=true;}
    }
    if(volumeCreated) {try {await docker(['volume','rm',volume]);}catch{report.passed=false;report.cleanupFailed=true;}}
    if(keysVolumeCreated) {try {await docker(['volume','rm',keysVolume]);}catch{report.passed=false;report.cleanupFailed=true;}}
    if(server) await new Promise(resolve=>server.close(resolve));
    if(created) {try {await admin.query('DROP DATABASE '+databaseName+' WITH (FORCE)');await admin.query('DROP ROLE IF EXISTS '+roleName);}catch{report.passed=false;report.cleanupFailed=true;}}
    await admin?.end();if(work)rmSync(work,{recursive:true,force:true});report.finishedAt=new Date().toISOString();
    if(report.source){const output=join(root,'artifacts/api-image-runtime');mkdirSync(output,{recursive:true,mode:0o700});writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});}
  }
  console.log(JSON.stringify({contract:report.contract,passed:report.passed,...(failed?{failure:phase}:{})}));process.exitCode=report.passed?0:1;
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  try { await main(); }
  catch { console.log(JSON.stringify({contract:'accesslobby.api-image-runtime.v1',passed:false,failure:'owned_fixture_failed'}));process.exitCode=1; }
}
