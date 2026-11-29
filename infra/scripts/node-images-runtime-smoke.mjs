#!/usr/bin/env node
/** Checks the three actual Node images in owned, network-isolated hosted-CI
 * containers. The separate API image gate remains required for migrations,
 * compiled operator commands and authenticated identity behaviour. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciProfile, closedExitCode } from './api-image-runtime-smoke.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const images = Object.freeze({ api: 'accesslobby-api:ci', web: 'accesslobby-web:ci', 'reference-consumer': 'accesslobby-reference-consumer:ci' });
export const managerPaths = Object.freeze([
  '/usr/local/lib/node_modules/npm', '/usr/local/lib/node_modules/pnpm', '/usr/local/lib/node_modules/corepack',
  '/usr/local/bin/npm', '/usr/local/bin/npx', '/usr/local/bin/pnpm', '/usr/local/bin/pnpx',
  '/usr/local/bin/corepack', '/usr/local/bin/yarn', '/usr/local/bin/yarnpkg',
  '/root/.npm', '/root/.local/share/pnpm', '/root/.cache/node/corepack', '/root/.cache/yarn',
  '/home/node/.npm', '/home/node/.local/share/pnpm', '/home/node/.cache/node/corepack', '/home/node/.cache/yarn'
]);

export function collectManagerPresence(filesystemRoot = '/') {
  const present = {};
  for (const location of managerPaths) {
    try { lstatSync(join(filesystemRoot, location.slice(1))); present[location] = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; present[location] = false; }
  }
  try { present.yarnDistribution = readdirSync(join(filesystemRoot, 'opt')).some(name => name.startsWith('yarn-v')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; present.yarnDistribution = false; }
  return present;
}

// Only tests supply an owned filesystem fixture. Actual image execution below
// always uses the sealed inventoryProgram constant, never an argument or env root.
export function inventoryProgramForFilesystem(filesystemRoot) {
  assert(typeof filesystemRoot === 'string' && isAbsolute(filesystemRoot), 'absolute_inventory_root_required');
  return `
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const managerPaths = ${JSON.stringify(managerPaths)};
${collectManagerPresence.toString()}
console.log(JSON.stringify({nodeVersion:process.version,builtinUndici:process.versions.undici,fetchAvailable:typeof fetch==='function',managerPresence:collectManagerPresence(${JSON.stringify(filesystemRoot)})}));
`;
}
export const inventoryProgram = inventoryProgramForFilesystem('/');

export function validateInventory(value) {
  assert.equal(value.nodeVersion, 'v24.22.3', 'node_runtime_changed');
  assert.equal(value.builtinUndici, '7.30.2', 'builtin_fetch_runtime_changed');
  assert.equal(value.fetchAvailable, true, 'builtin_fetch_missing');
  assert.deepEqual(value.managerPresence, Object.fromEntries([...managerPaths, 'yarnDistribution'].map(name => [name, false])), 'global_package_manager_or_cache_present');
}

export async function probePublicStartup(origin, marker, privateDenial, attempts = 40) {
  let ready = false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(origin + '/', {signal: AbortSignal.timeout(1000)}), body = await response.text();
      if (response.status === 200 && body.includes(marker)) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('public_startup_not_ready');
  if (privateDenial && (await fetch(origin + '/private', {signal: AbortSignal.timeout(1000)})).status !== 401) throw new Error('anonymous_private_denial_missing');
  return privateDenial ? {publicStartup: true, anonymousPrivateDenied: true} : {publicStartup: true};
}

export function startupProgram(role) {
  assert(['web', 'reference-consumer'].includes(role), 'known_startup_role_required');
  const origin = role === 'web' ? 'http://127.0.0.1:3000' : 'http://127.0.0.1:4000';
  const marker = role === 'web' ? 'AccessLobby' : 'AccessLobby reference app';
  return `${probePublicStartup.toString()}\nconsole.log(JSON.stringify(await probePublicStartup(${JSON.stringify(origin)},${JSON.stringify(marker)},${role === 'reference-consumer'})));`;
}

async function main() {
  const report = { contract: 'accesslobby.node-images-runtime.v1', passed: false,
    scope: 'actual CI Node images; known global manager/cache locations and network-isolated public startup',
    actualDockerImages: true, liveTested: false, images: {}, startedAt: new Date().toISOString() };
  let phase = 'preflight', work, commandEnv, cleaning = false;
  const owned = [], tag = randomUUID(), deadline = Date.now() + 120000;
  async function command(args, allowFailure = false) {
    const child = spawn('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', '--config', join(work, 'docker'), ...args], {env: commandEnv, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '', stderr = '', excessive = false;
    const capture = (output, chunk) => { if (output === 'out') stdout += chunk; else stderr += chunk;
      if (stdout.length + stderr.length > 1048576) { excessive = true; child.kill('SIGKILL'); } };
    child.stdout.on('data', chunk => capture('out', chunk)); child.stderr.on('data', chunk => capture('err', chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), cleaning ? 15000 : Math.max(1, Math.min(30000, deadline - Date.now())));
    let code; try { code = await closedExitCode(child); } finally { clearTimeout(timer); }
    assert(!excessive && (allowFailure || code === 0), 'owned_node_image_command_refused');
    return {code, stdout, stderr};
  }
  const docker = async args => (await command(args)).stdout.trim();
  const protections = ['--pull', 'never', '--label', 'accesslobby.node-image-fixture=' + tag, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '128', '--memory', '512m'];
  try {
    assert.equal(process.argv.length, 2, 'arguments_not_allowed');
    const profile = ciProfile(process.env); report.source = process.env.GITHUB_SHA;
    work = mkdtempSync(join(profile.temporary, 'accesslobby-node-images-')); mkdirSync(join(work, 'docker'), {mode: 0o700});
    commandEnv = {PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: work};
    for (const [role, imageTag] of Object.entries(images)) {
      phase = role + '_inventory';
      const image = await docker(['image', 'inspect', '--format', '{{.Id}}', imageTag]); assert.match(image, /^sha256:[a-f0-9]{64}$/);
      const item = report.images[role] = {imageId: image};
      const name = 'al-node-image-' + randomUUID(); owned.push(name);
      const inventory = await command(['run', '--rm', '--name', name, ...protections, '--user', '0:0', '--entrypoint', 'node', image, '--input-type=module', '-e', inventoryProgram]);
      const value = JSON.parse(inventory.stdout); validateInventory(value);
      item.nodeVersion = value.nodeVersion; item.builtinUndici = value.builtinUndici; item.globalManagersAndKnownCachesAbsent = true;
      if (role !== 'api') {
        phase = role + '_startup'; const running = 'al-node-image-' + randomUUID(); owned.push(running);
        const environment = role === 'web'
          ? {HOSTNAME: '0.0.0.0', PORT: '3000', WEB_BASE_URL: 'https://web.example.test', OIDC_ISSUER: 'https://iam.example.test/realms/accesslobby-first-party', OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: 'ci-only-placeholder', API_INTERNAL_URL: 'http://api:3001', PUBLIC_REGISTRATION_ENABLED: 'false'}
          : {CONSUMER_ORIGIN: 'https://consumer.example.test', OIDC_ISSUER: 'https://iam.example.test/realms/accesslobby-first-party', OIDC_CLIENT_ID: 'reference-consumer', ACCESSLOBBY_API_URL: 'https://api.example.test', PUBLIC_REGISTRATION_ENABLED: 'false'};
        await docker(['run', '-d', '--name', running, ...protections, ...Object.entries(environment).flatMap(([key, value]) => ['--env', key + '=' + value]), image]);
        const startup = JSON.parse(await docker(['exec', running, 'node', '--input-type=module', '-e', startupProgram(role)]));
        assert.deepEqual(startup, role === 'web' ? {publicStartup: true} : {publicStartup: true, anonymousPrivateDenied: true}); Object.assign(item, startup);
      }
      assert.equal(await docker(['image', 'inspect', '--format', '{{.Id}}', imageTag]), image, 'input_image_changed'); item.imageIdentityUnchanged = true;
    }
    phase = 'final_image_identity';
    for (const [role, imageTag] of Object.entries(images)) assert.equal(await docker(['image', 'inspect', '--format', '{{.Id}}', imageTag]), report.images[role].imageId, 'input_image_changed');
    report.passed = true;
  } catch { report.failure = phase; }
  finally {
    cleaning = true;
    for (const name of owned.reverse()) {
      try {
        const found = await command(['container', 'inspect', '--format', '{{.Id}} {{index .Config.Labels "accesslobby.node-image-fixture"}}', name], true);
        if (found.code === 0) {
          const [id, label, ...extra] = found.stdout.trim().split(' '); assert.match(id, /^[a-f0-9]{64}$/); assert.equal(label, tag); assert.equal(extra.length, 0);
          await docker(['container', 'rm', '--force', id]);
          const absent = await command(['container', 'inspect', id], true); assert(absent.code !== 0 && /No such (?:object|container)/i.test(absent.stderr), 'owned_container_cleanup_unconfirmed');
        } else assert(/No such (?:object|container)/i.test(found.stderr), 'owned_container_inspection_unavailable');
      } catch { report.passed = false; report.cleanupFailed = true; }
    }
    if (work) rmSync(work, {recursive: true, force: true}); report.finishedAt = new Date().toISOString();
    if (report.source) {
      const output = join(root, 'artifacts/node-images-runtime'); mkdirSync(output, {recursive: true, mode: 0o700});
      writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
    }
  }
  console.log(JSON.stringify({contract: report.contract, passed: report.passed, ...(report.failure ? {failure: report.failure} : {})})); process.exitCode = report.passed ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { await main(); }
  catch { console.log(JSON.stringify({contract: 'accesslobby.node-images-runtime.v1', passed: false, failure: 'owned_fixture_failed'})); process.exitCode = 1; }
}
