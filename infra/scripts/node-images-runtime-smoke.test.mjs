import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { collectManagerPresence, inventoryProgram, inventoryProgramForFilesystem, managerPaths, validateInventory, startupProgram, probePublicStartup } from './node-images-runtime-smoke.mjs';

const cleanInventory = () => ({nodeVersion: 'v24.22.3', builtinUndici: '7.30.2', fetchAvailable: true,
  managerPresence: Object.fromEntries([...managerPaths, 'yarnDistribution'].map(name => [name, false]))});

test('actual filesystem collection distinguishes a missing manager, real directory and dangling launcher', () => {
  const root = mkdtempSync(join(tmpdir(), 'node-manager-presence-'));
  try {
    assert.deepEqual(collectManagerPresence(root), cleanInventory().managerPresence);
    mkdirSync(join(root, 'usr/local/lib/node_modules/npm'), {recursive: true});
    mkdirSync(join(root, 'usr/local/bin'), {recursive: true});
    symlinkSync('../lib/node_modules/absent/bin/pnpm.cjs', join(root, 'usr/local/bin/pnpm'));
    mkdirSync(join(root, 'opt/yarn-v1.22.22'), {recursive: true});
    const value = collectManagerPresence(root);
    assert.equal(value['/usr/local/lib/node_modules/npm'], true); assert.equal(value['/usr/local/bin/pnpm'], true); assert.equal(value.yarnDistribution, true);
    assert.throws(() => validateInventory({...cleanInventory(), managerPresence: value}));
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('filesystem inspection errors cannot become absence evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'node-manager-invalid-'));
  try { writeFileSync(join(root, 'usr'), 'not-a-directory'); assert.throws(() => collectManagerPresence(root)); }
  finally { rmSync(root, {recursive: true, force: true}); }
});

test('only the exact complete runtime and absence inventory passes', () => {
  validateInventory(cleanInventory());
  for (const mutate of [x => x.nodeVersion = 'v24.22.2', x => x.builtinUndici = '6.28.0', x => x.fetchAvailable = false,
    x => delete x.managerPresence['/usr/local/bin/npm'], x => x.managerPresence.extra = false,
    ...[...managerPaths, 'yarnDistribution'].map(name => x => { x.managerPresence[name] = true; })]) {
    const value = cleanInventory(); mutate(value); assert.throws(() => validateInventory(value));
  }
});

test('baked inventory executes against an owned fixture while the actual image program stays sealed to real root', () => {
  const root = mkdtempSync(join(tmpdir(), 'node-manager-program-'));
  try {
    mkdirSync(join(root, 'usr/local/lib/node_modules/npm'), {recursive: true});
    mkdirSync(join(root, 'usr/local/bin'), {recursive: true});
    symlinkSync('../missing-pnpm', join(root, 'usr/local/bin/pnpm'));
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', inventoryProgramForFilesystem(root)], {encoding: 'utf8'});
    assert.equal(result.status, 0, 'owned_fixture_inventory_failed'); const value = JSON.parse(result.stdout);
    assert.equal(value.nodeVersion, process.version); assert.equal(value.builtinUndici, process.versions.undici);
    assert.deepEqual(value.managerPresence, collectManagerPresence(root)); assert.equal(value.fetchAvailable, typeof fetch === 'function');
    assert.equal(value.managerPresence['/usr/local/lib/node_modules/npm'], true); assert.equal(value.managerPresence['/usr/local/bin/pnpm'], true);
    assert.match(inventoryProgram, /managerPresence:collectManagerPresence\("\/"\)/);
    assert.doesNotMatch(inventoryProgram, /process\.(?:argv|env)/);
    for (const invalid of ['', 'relative', undefined]) assert.throws(() => inventoryProgramForFilesystem(invalid));
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('real permission-denied inspection fails without reporting a clean inventory for root or ordinary UID', () => {
  const root = mkdtempSync(join(tmpdir(), 'node-manager-permission-')), denied = join(root, 'root');
  mkdirSync(denied, {mode: 0o000});
  try {
    const args = ['--input-type=module', '-e', inventoryProgramForFilesystem(root)];
    // A root test process must drop DAC bypass capabilities so the same genuine
    // mode-000 filesystem denial is exercised, rather than skipped or simulated.
    const result = process.getuid() === 0
      ? spawnSync('/usr/bin/setpriv', ['--bounding-set=-dac_override,-dac_read_search', '--inh-caps=-all', '--ambient-caps=-all', process.execPath, ...args], {encoding: 'utf8'})
      : spawnSync(process.execPath, args, {encoding: 'utf8'});
    assert.equal(result.status, 1, 'permission_fixture_must_fail'); assert.equal(result.stdout, '', 'permission_failure_cannot_emit_inventory');
    assert.match(result.stderr, /EACCES/, 'permission_fixture_requires_real_EACCES');
  } finally { chmodSync(denied, 0o700); rmSync(root, {recursive: true, force: true}); }
});

test('startup proof uses the real fixed public port and rejects unknown image roles', () => {
  assert.match(startupProgram('web'), /127\.0\.0\.1:3000/);
  assert.match(startupProgram('reference-consumer'), /127\.0\.0\.1:4000/);
  assert.match(startupProgram('reference-consumer'), /"AccessLobby reference app",true/);
  for (const role of ['api', 'arbitrary', '__proto__']) assert.throws(() => startupProgram(role));
});

test('real HTTP startup probe requires the expected successful page and a genuine 401 denial', {timeout: 5000}, async () => {
  let status = 200, body = 'AccessLobby reference app', privateStatus = 401;
  const server = createServer((request, response) => {
    response.statusCode = request.url === '/private' ? privateStatus : status; response.end(body);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    assert.deepEqual(await probePublicStartup(origin, body, true, 1), {publicStartup: true, anonymousPrivateDenied: true});
    privateStatus = 200; await assert.rejects(probePublicStartup(origin, body, true, 1), /anonymous_private_denial_missing/);
    privateStatus = 401; status = 503; await assert.rejects(probePublicStartup(origin, body, true, 1), /public_startup_not_ready/);
    status = 200; body = 'Wrong service'; await assert.rejects(probePublicStartup(origin, 'AccessLobby reference app', true, 1), /public_startup_not_ready/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('actual entrypoint refuses untrusted local configuration before Docker operations', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./node-images-runtime-smoke.mjs', import.meta.url))], {env: {PATH: process.env.PATH}, encoding: 'utf8'});
  assert.equal(result.status, 1); assert.deepEqual(JSON.parse(result.stdout), {contract: 'accesslobby.node-images-runtime.v1', passed: false, failure: 'preflight'});
});
