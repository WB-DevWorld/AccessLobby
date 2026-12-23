import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

/**
 * The activation worker's service-account secret (ADR 034, ACT-002).
 *
 * The migration job makes it on a volume that only iam-config and the worker
 * read, so nobody creates, copies or stores it, and the public API never sees it.
 */
function stored(path: string): string | null {
  try { return readFileSync(path, 'utf8').trim() || null; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Keeps the current secret across deploys; `false` removes it, which switches the account off.
 * `provided` is for production on two servers (HOST-002): each has its own volume, and both must hold the same secret. */
export function ensureWorkerSecret(path: string, enabled: string | undefined, provided?: string): 'kept' | 'created' | 'removed' {
  if (enabled !== undefined && enabled !== '' && enabled !== 'true' && enabled !== 'false') throw new Error('invalid_worker_switch');
  if (enabled === 'false') { rmSync(path, { force: true }); return 'removed'; }
  if (provided && !/^[0-9a-f]{64}$/.test(provided)) throw new Error('invalid_worker_secret');
  const current = stored(path) ?? '';
  if (provided ? current === provided : /^[0-9a-f]{64}$/.test(current)) return 'kept';
  const next = `${path}.next`;
  writeFileSync(next, `${provided || randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
  return 'created';
}

export function workerSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ACTIVATION_WORKER_CLIENT_SECRET) return env.ACTIVATION_WORKER_CLIENT_SECRET;
  return env.ACTIVATION_WORKER_SECRET_FILE ? stored(env.ACTIVATION_WORKER_SECRET_FILE) ?? undefined : undefined;
}
