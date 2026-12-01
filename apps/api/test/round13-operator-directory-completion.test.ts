import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import { OperatorAccessDirectoryStore } from '../src/operator-access-directory.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError } from '../src/operators.js';

const live = { skip: !process.env.TEST_DATABASE_URL };

/** Keep every database query real; model an owned clock crossing at its awaited reply. */
function finalReadReply(pool: Pool, reply: () => void) {
  let revocationReads = 0;
  const observedPool = new Proxy(pool, {
    get(target, property) {
      if (property === 'connect') return async () => {
        const db = await target.connect();
        return new Proxy(db, {
          get(client, name) {
            if (name === 'query') return async (...args: unknown[]) => {
              const result = await Reflect.apply(client.query, client, args);
              if (typeof args[0] === 'string' && args[0].startsWith('SELECT 1 FROM revoked_oidc_sessions')) {
                if (++revocationReads === 2) reply();
              }
              return result;
            };
            const value = Reflect.get(client, name);
            return typeof value === 'function' ? value.bind(client) : value;
          },
        });
      };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { pool: observedPool, reads: () => revocationReads };
}

async function fixture() {
  const database = await openIsolatedDatabase();
  const actor = randomUUID();
  const auth = { issuer: 'https://directory-completion.fixture.invalid', subject: randomUUID(),
    client: 'accesslobby-web', sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000),
    expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await database.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor]);
  await database.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)',
    [auth.issuer, auth.subject, actor]);
  await manageOperatorRole(database.pool, actor, 'grant', 'support_reader', 'directory-completion-fixture');
  return { ...database, actor, auth };
}

test('actual operator directory refuses token expiry during the final database reply', live, async () => {
  const f = await fixture();
  const originalNow = Date.now;
  let now = originalNow();
  const observed = finalReadReply(f.pool, () => { now = f.auth.expiresAt * 1000; });
  try {
    Date.now = () => now;
    const store = new OperatorAccessDirectoryStore(observed.pool);
    await assert.rejects(store.list(f.actor, f.auth), (error: unknown) =>
      error instanceof OperatorError && error.status === 401 && error.code === 'session_ended');
    assert.equal(observed.reads(), 2);
  } finally { Date.now = originalNow; await f.close(); }
});

test('actual operator directory preserves current authority just before the expiry boundary', live, async () => {
  const f = await fixture();
  const originalNow = Date.now;
  let now = originalNow();
  const observed = finalReadReply(f.pool, () => { now = f.auth.expiresAt * 1000 - 1; });
  try {
    Date.now = () => now;
    const result = await new OperatorAccessDirectoryStore(observed.pool).list(f.actor, f.auth);
    assert.equal(observed.reads(), 2);
    assert.equal(result.operators.length, 1);
    assert.equal(result.operators[0]!.personId, f.actor);
    assert.equal(result.operators[0]!.grants[0]!.effective, true);
  } finally { Date.now = originalNow; await f.close(); }
});
