import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { suspendForDeletion } from '../src/account-deletion.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorStore, type OperatorRole } from '../src/operators.js';
import { emailLookupsPerHour, PersonEmailLookupStore } from '../src/person-email-lookup.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

test('an identity operator finds one account by its whole verified address, and every search is recorded without it', async () => {
  const f = await openIsolatedDatabase(); try {
    const identities = new PostgresIdentityStore(f.pool), lookup = new PersonEmailLookupStore(f.pool, new OperatorStore(f.pool));
    const signIn = async (verifiedEmail?: string, role?: OperatorRole) => {
      const now = Math.floor(Date.now() / 1000);
      const auth: AuthenticatedSubject = { issuer: 'https://iam.lookup.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web',
        sid: randomUUID(), issuedAt: now - 1, expiresAt: now + 300, ...(verifiedEmail ? { verifiedEmail } : {}) };
      const { id } = await identities.resolve(auth);
      if (role) await f.pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test-grant')", [id, role]);
      await lookup.record(id, auth);
      return { id, auth };
    };
    const operator = await signIn(undefined, 'identity_operator'), reader = await signIn(undefined, 'support_reader');
    const ama = await signIn('ama@example.test'), plain = await signIn();
    const find = async (email: string) => (await lookup.find(operator.id, { email }, operator.auth)).personId;

    assert.equal(await find(' AMA@Example.test '), ama.id);
    assert.equal(await find('ama@example.tes'), null);
    await assert.rejects(lookup.find(reader.id, { email: 'ama@example.test' }, reader.auth), code(403, 'operator_access_denied'));
    await assert.rejects(lookup.find(ama.id, { email: 'ama@example.test' }, ama.auth), code(403, 'operator_access_denied'));
    for (const body of [null, {}, { email: 'ama' }, { email: '%' }, { email: 'ama@example.test', all: true }]) {
      await assert.rejects(lookup.find(operator.id, body, operator.auth), code(400, 'invalid_person_email'));
    }
    const stored = JSON.stringify([(await f.pool.query('SELECT * FROM person_email_lookups')).rows, (await f.pool.query('SELECT * FROM operator_audit_events')).rows]);
    assert(!stored.includes('ama@')); assert(!stored.includes(plain.id), 'an unverified address leaves nothing');
    assert.deepEqual((await f.pool.query("SELECT target_type,target_id FROM operator_audit_events WHERE action='person.email_lookup' ORDER BY id")).rows,
      [{ target_type: 'person', target_id: ama.id }, { target_type: 'person_search', target_id: 'no_match' }]);

    // A changed address replaces the old one, and an address moves to the account that proves it last.
    await lookup.record(ama.id, { ...ama.auth, verifiedEmail: 'ama.new@example.test' });
    assert.deepEqual([await find('ama@example.test'), await find('ama.new@example.test')], [null, ama.id]);
    const next = await signIn('ama.new@example.test');
    assert.equal(await find('ama.new@example.test'), next.id);

    await f.pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      SELECT $1,'person.email_lookup','person_search','no_match','operator-console' FROM generate_series(1,$2::int)`, [operator.id, emailLookupsPerHour - 6]);
    const burst = await Promise.allSettled(Array.from({ length: 4 }, () => find('nobody@example.test')));
    assert.equal(burst.filter(item => item.status === 'fulfilled').length, 1, 'searches sent together share the limit');
    for (const item of burst) if (item.status === 'rejected') assert(code(429, 'person_email_lookup_limit')(item.reason));

    const db = await f.pool.connect();
    try { await suspendForDeletion(db, next.id, 'active', operator.id, 'test-close'); } finally { db.release(); }
    assert.equal((await f.pool.query('SELECT 1 FROM person_email_lookups WHERE person_id=$1', [next.id])).rowCount, 0, 'a closed account cannot be found by its address');
  } finally { await f.close(); }
});
