import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountSessionsStore } from '../src/account-sessions.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { delayedCommitReply } from './commit-reply-fixture.js';
import { openIsolatedDatabase } from './isolated-database.js';

for (const operation of ['list', 'history'] as const) {
  test(`own-session ${operation} refuses disclosure when its actual COMMIT reply passes bearer expiry`, async () => {
    const f = await openIsolatedDatabase();
    try {
      const actor = { issuer: 'https://account-read.fixture.invalid/realms/owned', subject: randomUUID(),
        client: 'accesslobby-web', sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000),
        expiresAt: Math.floor(Date.now() / 1000) + 300 };
      const person = await new PostgresIdentityStore(f.pool).resolve(actor);
      const store = new AccountSessionsStore(f.pool);
      await new PeerSessions(f.pool, actor.issuer, async () => true).issue({ ...actor, client: 'owned-private-app' }, person.id);
      const page = await store.list(person.id, actor);
      assert.equal(page.sessions.length, 1);
      if (operation === 'history') await store.end(person.id, actor, page.sessions[0]!.handle,
        { expectedState: page.sessions[0]!.expectedState });
      const counts = async () => (await f.pool.query(`SELECT
        (SELECT count(*)::int FROM peer_session_receipts) AS receipts,
        (SELECT count(*)::int FROM account_session_endings) AS endings,
        (SELECT count(*)::int FROM account_security_events) AS history,
        (SELECT count(*)::int FROM operator_audit_events) AS audit`)).rows[0];
      const before = await counts();
      const short = { ...actor, expiresAt: Math.floor(Date.now() / 1000) + 3 };
      const observed = delayedCommitReply(f.pool, new Date(short.expiresAt * 1000));
      // Every SQL statement and clock is real. The connection wrapper delays only
      // delivery of the successful COMMIT response until this bearer's deadline.
      await assert.rejects(new AccountSessionsStore(observed.pool)[operation](person.id, short), (error: unknown) =>
        error instanceof OperatorError && error.status === 401 && error.code === 'account_session_unauthorized');
      assert.equal(observed.commits(), 1);
      assert.deepEqual(await counts(), before, 'Refusing a read must not change receipts, endings, history or audits');
      const current = await store[operation](person.id, actor);
      assert.equal('sessions' in current ? current.sessions.length : current.events.length, 1,
        'The same owned records remain readable with current authentication');
    } finally { await f.close(); }
  });
}
