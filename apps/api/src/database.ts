import { Pool, type Client, type PoolClient } from 'pg';

export type DatabaseFailure = { readonly event: 'database.connection_failed'; readonly phase: 'idle' | 'active' };
export type DatabaseFailureReporter = (failure: DatabaseFailure) => void;

/** API pool only. Migrations/private workers retain their separately bounded
 * transactions. A failed or uncertain operation is never automatically retried. */
export function createDatabasePool(connectionString: string, reportFailure?: DatabaseFailureReporter): Pool {
  const pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000,
    statement_timeout: 5000, lock_timeout: 5000, query_timeout: 6000 });
  const acquired = new WeakSet<PoolClient>(), failed = new WeakSet<PoolClient>();
  const report = (client: PoolClient, phase: DatabaseFailure['phase']) => {
    if (failed.has(client)) return;
    failed.add(client);
    // Error/SQL/connection values never cross this reporting boundary. A failed
    // diagnostic destination must not turn a database outage into an API crash.
    try { reportFailure?.({ event: 'database.connection_failed', phase }); } catch { /* No unsafe fallback log. */ }
  };
  pool.on('error', (_error, client) => { report(client, 'idle'); });
  pool.on('acquire', client => { acquired.add(client); });
  pool.on('release', (_error, client) => { acquired.delete(client); });
  pool.on('remove', client => { acquired.delete(client); });
  pool.on('connect', client => {
    // pg removes its idle error listener on checkout. Retain this listener for
    // fatal events that can arrive after the active query's promise rejected.
    client.on('error', () => { if (acquired.has(client)) report(client, 'active'); });
    const retireOnFailure = (error: unknown) => {
      if (!(error instanceof Error)) return;
      const fields = error as Error & { severity?: string; code?: string };
      const transportTimeout = error.message === 'Query read timeout';
      const connectionFailure = fields.severity === 'FATAL' || fields.severity === 'PANIC' ||
        (typeof fields.code === 'string' && (/^08[0-9A-Z]{3}$/.test(fields.code) ||
          ['57P01', '57P02', '57P03', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(fields.code)));
      if (!transportTimeout && !connectionFailure) return;
      report(client, 'active');
      // A fatal server reply can reject before pg marks the connection dead;
      // its client-side timer also leaves the server statement running. Close
      // before caller recovery can release either connection back to the pool.
      void (client as PoolClient & Pick<Client, 'end'>).end().catch(() => {});
    };
    const query = client.query;
    client.query = function (...args: unknown[]) {
      const callback = args.at(-1);
      if (typeof callback === 'function') {
        args[args.length - 1] = function (this: unknown, ...values: unknown[]) {
          retireOnFailure(values[0]);
          return Reflect.apply(callback, this, values);
        };
      }
      const result: unknown = Reflect.apply(query, client, args);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        return (result as Promise<unknown>).catch((error: unknown) => { retireOnFailure(error); throw error; });
      }
      return result;
    } as PoolClient['query'];
  });
  return pool;
}

/** Pool for the background workers. A connection cut while a pass uses it ends
 * that pass, and the next one opens a new connection. Without a listener on the
 * client itself, Node would end the whole program: pg removes its own on checkout. */
export function createWorkerPool(connectionString: string, max: number): Pool {
  const pool = new Pool({ connectionString, max });
  pool.on('error', () => { /* A dropped idle connection is retried on the next pass. */ });
  pool.on('connect', client => { client.on('error', () => { /* The query in progress rejects too. */ }); });
  return pool;
}
