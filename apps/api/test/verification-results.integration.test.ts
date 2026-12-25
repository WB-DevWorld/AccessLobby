import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { AccountExportStore } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { parseVerificationResult, verificationResultContract, verificationServiceId, VerificationResultStore } from '../src/verification-results.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const result = (type: 'person' | 'organization', id: string, change: Record<string, unknown> = {}) => ({
  contract: verificationResultContract, subject: { type, id }, aspect: type === 'person' ? 'identity' : 'organization_type',
  ...(type === 'organization' ? { claimedValue: 'business' } : {}), outcome: 'verified', evidenceReference: 'ztv-evidence-1',
  decidedAt: ago(60), verifierCaseReference: `ztv-${randomUUID()}`, ...change });

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async () => {
    const actor = { issuer: 'https://checks.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
  };
  const [verifier, reviewer, person, stranger] = [await signIn(), await signIn(), await signIn(), await signIn()];
  const app = randomUUID(), service = randomUUID();
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host,review_reference)
    VALUES($1,'checks-web','Checks',$2,'https://checks.example.test/callback','https://checks.example.test/','hidden','grant_required',$3,'active','first_party',now(),now(),'checks.example.test','test:checks')`,
  [app, verifier.id, randomBytes(32).toString('hex')]);
  await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_person_id,created_by,responsible_person_id,expires_at,status,decided_by,decided_at,decision_reference)
    VALUES($1,'service','Checks service','Sends the outcome of checks.',$2,$2,$2,now()+interval '30 days','approved',$3,now(),'ticket:1')`, [service, verifier.id, reviewer.id]);
  await pool.query("INSERT INTO machine_identity_applications(machine_identity_id,application_id,access) VALUES($1,$2,'write')", [service, app]);
  await pool.query(`INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by,status,ready_at)
    VALUES($1,'{}',$2,$3,'ready',now()-interval '1 minute')`, [service, randomBytes(32).toString('base64url'), verifier.id]);
  const connections = new AccountConnectionsStore(pool), organizations = new OrganizationStore(pool);
  await connections.record(person.id, { ...person.actor, client: 'checks-web' });
  const store = new VerificationResultStore(pool, service), machine = () => ({ identityId: service, issuedAt: now() });
  const organization = (await organizations.create(person.id, 'Corner Shop', undefined, { organizationType: 'business', businessCategory: null })).id;
  const send = (body: unknown) => store.record(machine(), body);
  const typeStatus = async () => (await pool.query('SELECT type_status FROM organizations WHERE id=$1', [organization])).rows[0].type_status;
  return { pool, close, store, service, machine, person, stranger, organization, organizations, send, typeStatus };
}

test('nothing beyond the outcome and opaque references is accepted', () => {
  const id = randomUUID();
  assert.equal(parseVerificationResult(result('person', id)).claimedValue, null);
  assert.equal(parseVerificationResult(result('organization', id)).claimedValue, 'business');
  const { claimedValue: _, ...untyped } = result('organization', id) as Record<string, unknown>;
  for (const bad of [null, [], {}, untyped, result('person', id, { claimedValue: 'Ama Mensah' }), result('person', id, { documentNumber: 'GHA-1' }), result('person', id, { contract: 'other' }),
    result('person', id, { aspect: 'organization_type', claimedValue: 'business' }), result('person', id, { aspect: 'background' }), result('person', 'x'), result('person', id, { outcome: 'self_described' }),
    result('person', id, { evidenceReference: 'ama@example.test' }), result('person', id, { evidenceReference: 'Ama Mensah' }), result('person', id, { verifierCaseReference: '' }),
    result('person', id, { decidedAt: '2026-12-24' }), result('person', id, { decidedAt: '2026-13-45T00:00:00Z' }), result('person', id, { decidedAt: ago(-3600) })]) {
    assert.throws(() => parseVerificationResult(bad), refusal(400, 'invalid_verification_result'), JSON.stringify(bad));
  }
});

test('it is off without a registered service, and only that service may send', async () => {
  assert.equal(verificationServiceId(''), null);
  assert.equal(verificationServiceId(undefined), null);
  assert.throws(() => verificationServiceId('true'));
  const f = await fixture();
  try {
    const body = result('person', f.person.id);
    await assert.rejects(new VerificationResultStore(f.pool, null).record(f.machine(), body), refusal(404, 'not_found'));
    await assert.rejects(f.store.record({ identityId: randomUUID(), issuedAt: now() }, body), refusal(403, 'machine_access_denied'));
    // A token from before the current key was in place.
    await assert.rejects(f.store.record({ identityId: f.service, issuedAt: now() - 3600 }, body), refusal(403, 'machine_access_denied'));
    await f.pool.query("UPDATE machine_identities SET status='stopped',stopped_by=responsible_person_id,stopped_at=now() WHERE id=$1", [f.service]);
    await assert.rejects(f.send(body), refusal(403, 'machine_access_denied'));
    assert.equal((await f.pool.query('SELECT 1 FROM verification_results')).rowCount, 0);
  } finally { await f.close(); }
});

test('a person who used the service sees the result, and nobody else does', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.send(result('person', f.stranger.id)), refusal(404, 'subject_not_found'), 'Knowing an ID is not enough');
    await assert.rejects(f.send(result('person', randomUUID())), refusal(404, 'subject_not_found'));
    const own = async () => (await f.store.own(f.person.id, f.person.actor)).identity;
    assert.equal(await own(), null);
    await f.send(result('person', f.person.id, { outcome: 'pending', decidedAt: ago(120) }));
    assert.equal((await own())?.outcome, 'pending');
    const verified = result('person', f.person.id), first = await f.send(verified);
    assert.equal(first.changed, true);
    assert.deepEqual(await f.send(verified), { ...first, changed: false });
    await assert.rejects(f.send({ ...verified, outcome: 'rejected' }), refusal(409, 'case_reference_reused'));
    await assert.rejects(f.send(result('person', f.person.id, { outcome: 'rejected', decidedAt: ago(90) })), refusal(409, 'verification_result_out_of_date'));
    assert.deepEqual(await own(), { outcome: 'verified', decidedAt: verified.decidedAt });
    await assert.rejects(f.store.own(f.person.id, { ...f.person.actor, client: 'checks-web' }), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(f.store.own(f.person.id, f.stranger.actor), refusal(401, 'account_session_unauthorized'));
    const { identityChecks } = await new AccountExportStore(f.pool).export(f.person.id, f.person.actor);
    assert.deepEqual(identityChecks.map(check => check.outcome), ['pending', 'verified']);

    // After disconnecting, a new check is refused but taking one back still works.
    await f.pool.query('UPDATE person_application_connections SET disconnected_at=now()');
    await assert.rejects(f.send(result('person', f.person.id, { decidedAt: ago(30) })), refusal(404, 'subject_not_found'));
    await f.send(result('person', f.person.id, { outcome: 'withdrawn', decidedAt: ago(20) }));
    assert.equal(await own(), null);
  } finally { await f.close(); }
});

test('an organization type is marked for the type that was checked, and a new type starts again', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.send(result('organization', f.organization, { claimedValue: 'cooperative' })), refusal(409, 'subject_changed'));
    for (const [outcome, status, seconds] of [['pending', 'pending', 90], ['rejected', 'rejected', 80], ['verified', 'verified', 70], ['withdrawn', 'self_described', 60], ['verified', 'verified', 50]] as const) {
      await f.send(result('organization', f.organization, { outcome, decidedAt: ago(seconds) }));
      assert.equal(await f.typeStatus(), status);
    }
    await f.organizations.updateProfile(f.person.id, f.organization, { organizationType: 'nonprofit', businessCategory: null });
    assert.equal(await f.typeStatus(), 'self_described');
    await assert.rejects(f.send(result('organization', f.organization, { decidedAt: ago(10) })), refusal(409, 'subject_changed'));

    const other = (await f.organizations.create(f.stranger.id, 'Unknown Shop', undefined, { organizationType: 'business', businessCategory: null })).id;
    await assert.rejects(f.send(result('organization', other)), refusal(404, 'subject_not_found'));
  } finally { await f.close(); }
});

test('two results at once keep one order, and saved results cannot be edited', async () => {
  const f = await fixture();
  try {
    const decidedAt = ago(60);
    const both = await Promise.allSettled(['verified', 'rejected'].map(outcome => f.send(result('person', f.person.id, { outcome, decidedAt }))));
    assert.deepEqual(both.map(item => item.status).sort(), ['fulfilled', 'rejected']);
    await f.send(result('organization', f.organization));
    await assert.rejects(f.pool.query("UPDATE verification_results SET outcome='verified'"));
    await assert.rejects(f.pool.query('DELETE FROM verification_results WHERE organization_id IS NOT NULL'));
    // Account deletion removes the person's own results.
    assert.equal((await f.pool.query('DELETE FROM verification_results WHERE person_id=$1', [f.person.id])).rowCount, 1);
  } finally { await f.close(); }
});
