import assert from 'node:assert/strict';
import type { Pool } from 'pg';

/** Delay only delivery of a successful, real COMMIT reply until a real deadline. */
export function delayedCommitReply(pool: Pool, deadline: Date) {
  let commits = 0;
  const observed = new Proxy(pool, {
    get(target, key) {
      if (key === 'connect') return async () => {
        const db = await target.connect();
        return new Proxy(db, {
          get(connection, member) {
            if (member === 'query') return async (...args: unknown[]) => {
              const commit = typeof args[0] === 'string' && args[0] === 'COMMIT';
              if (commit) {
                assert.equal((await target.query('SELECT clock_timestamp()<$1::timestamptz AS before', [deadline])).rows[0].before,
                  true, 'the actual commit must begin before the selected deadline');
              }
              const result = await Reflect.apply(connection.query, connection, args);
              if (commit) {
                commits++;
                await target.query('SELECT pg_sleep(GREATEST(0,extract(epoch FROM ($1::timestamptz-clock_timestamp())))+0.025)', [deadline]);
                assert.equal((await target.query('SELECT $1::timestamptz<=clock_timestamp() AS expired', [deadline])).rows[0].expired, true);
                assert(Date.now() >= deadline.getTime(), 'the actual response deadline has passed without a mocked clock');
              }
              return result;
            };
            const value = Reflect.get(connection, member);
            return typeof value === 'function' ? value.bind(connection) : value;
          },
        });
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { pool: observed, commits: () => commits };
}
