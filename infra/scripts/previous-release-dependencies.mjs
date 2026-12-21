/** Install an archived previous release's own locked packages inside its owned
 * temporary directory, so this checkout's dependencies can move independently. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';

/** What `git archive` must include for the frozen install to resolve. */
export const dependencyManifests = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'apps/api/package.json', 'apps/web/package.json', 'examples/reference-consumer/package.json'];

export async function installPreviousDependencies(directory, workspacePackage) {
  // Development packages include the compiler. No install script may run, and
  // pnpm uses the previous release's lock and overrides, never this checkout's.
  const child = spawn('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--prod=false', '--filter', workspacePackage],
    { cwd: directory, env: { ...process.env, NODE_ENV: 'development' }, stdio: 'ignore', detached: true });
  const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, 120000);
  try {
    const [code] = await once(child, 'exit');
    if (code !== 0) throw new Error('Previous release dependency installation failed');
  } finally { clearTimeout(timer); }
}
