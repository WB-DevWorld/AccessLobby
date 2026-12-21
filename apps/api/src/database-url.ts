import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/**
 * Where a process finds its database connection.
 *
 * Deployments keep the API's least-privilege connection in a file on a volume
 * that only the migration job writes (SEC-003), so nobody has to create, copy
 * or store its password. DATABASE_URL, when set, always wins.
 */
export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (!env.DATABASE_URL_FILE) return undefined;
  const value = readFileSync(env.DATABASE_URL_FILE, 'utf8').trim();
  if (!URL.canParse(value) || new URL(value).protocol !== 'postgres:') throw new Error('invalid_database_url_file');
  return value;
}

/** The password already in use for `role`, so a repeated deploy never rotates it under a running API. */
export function storedRuntimePassword(path: string, role: string): string | null {
  let value: string;
  try { value = readFileSync(path, 'utf8').trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.username === role && /^[0-9a-f]{64}$/.test(url.password) ? url.password : null;
}

export const newRuntimePassword = () => randomBytes(32).toString('hex');

/** Writes the owner's URL with the runtime role's credentials, whole or not at all, readable by this user only. */
export function storeRuntimeUrl(path: string, ownerUrl: string, role: string, password: string): void {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = password;
  const next = `${path}.next`;
  writeFileSync(next, `${url.href}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}
