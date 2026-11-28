/** Build the exact previous public source in an exclusively owned temporary archive. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { cpSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

export const rollbackSource = '8f63578deb485a9457522f2b8ff0d4b89bb2c588';
const hash = value => createHash('sha256').update(value).digest('hex');
const files = ['apps/web/lib/current-identity.ts', 'apps/web/lib/oidc.ts', 'apps/web/app/auth/callback/route.ts',
  'apps/web/app/account/page.tsx', 'apps/web/components/ui.tsx', 'apps/api/src/main.ts', 'apps/web/package.json', 'apps/api/package.json'];

async function build(command, args, cwd) {
  const child = spawn(command, args, { cwd, env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: 'ignore', detached: true });
  let timer;
  try {
    const exit = once(child, 'exit');
    const result = await Promise.race([exit, new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
        reject(new Error('Owned previous-source build timed out'));
      }, 120000);
    })]);
    assert.equal(result[0], 0, 'Owned previous-source build failed');
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
    }
  }
}

export async function prepareRollbackArchive(root) {
  const directory = mkdtempSync(join(tmpdir(), 'accesslobby-web-rollback-'));
  const identity = lstatSync(directory);
  const ownedPath = realpathSync(directory);
  let removed = false;
  const cleanup = () => {
    if (removed) return;
    const current = lstatSync(directory);
    assert(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino &&
      realpathSync(directory) === ownedPath, 'Owned rollback archive identity changed');
    rmSync(directory, { recursive: true }); removed = true;
  };
  try {
    const archive = execFileSync('git', ['archive', rollbackSource, 'apps/web', 'apps/api', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'],
      { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', directory], { input: archive, stdio: ['pipe', 'ignore', 'ignore'] });
    const sources = Object.fromEntries(files.map(path => {
      const expected = execFileSync('git', ['show', rollbackSource + ':' + path], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
      const actual = readFileSync(resolve(directory, path));
      assert(actual.equals(expected), 'Previous-source archive must equal the exact Git source');
      return [path, hash(actual)];
    }));
    for (const path of ['pnpm-lock.yaml', 'apps/web/package.json', 'apps/api/package.json']) {
      assert(readFileSync(resolve(directory, path)).equals(readFileSync(resolve(root, path))),
        'Reusing installed dependencies requires the previous exact package and lock files');
    }
    for (const path of ['node_modules', 'apps/web/node_modules', 'apps/api/node_modules']) {
      symlinkSync(realpathSync(resolve(root, path)), resolve(directory, path), 'dir');
    }
    const webRequire = createRequire(resolve(root, 'apps/web/package.json'));
    const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
    // Webpack can consume linked runtime dependencies outside this disposable
    // archive. This is a local binary rehearsal, not a portable image package.
    await build(process.execPath, [webRequire.resolve('next/dist/bin/next'), 'build', '--webpack'], resolve(directory, 'apps/web'));
    await build(process.execPath, [apiRequire.resolve('typescript/bin/tsc'), '-p', resolve(directory, 'apps/api/tsconfig.json')], root);
    for (const [path, expected] of Object.entries(sources)) {
      assert.equal(hash(readFileSync(resolve(directory, path))), expected, 'Building must not rewrite previous product source');
    }
    const standalone = resolve(directory, 'apps/web/.next/standalone/apps/web');
    cpSync(resolve(directory, 'apps/web/public'), resolve(standalone, 'public'), { recursive: true });
    cpSync(resolve(directory, 'apps/web/.next/static'), resolve(standalone, '.next/static'), { recursive: true });
    const webServer = resolve(standalone, 'server.js'), apiServer = resolve(directory, 'apps/api/dist/main.js');
    const binaries = { webServer: hash(readFileSync(webServer)), webAccount: hash(readFileSync(resolve(standalone, '.next/server/app/account/page.js'))),
      apiServer: hash(readFileSync(apiServer)) };
    return { directory, standalone, webServer, apiServer, evidence: { source: rollbackSource, sources, binaries,
      archiveVerified: true, productSourcesUnchanged: true, dependencyManifestsMatch: true, oldMigratorRun: false, portableImageQualified: false }, cleanup };
  } catch {
    cleanup(); throw new Error('Owned previous-source archive qualification failed');
  }
}
