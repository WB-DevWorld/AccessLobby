import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { applicationChangesTick, ClientAddressesDiffer, moveClient } from '../src/application-change-worker.js';
import { ApplicationChangeStore } from '../src/application-changes.js';
import { ApplicationReadinessStore } from '../src/application-readiness.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorWaitingStore } from '../src/operator-waiting.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const fails = (status: number, code: string) => (error: unknown) =>
  (error instanceof ApplicationError || error instanceof OperatorError) && error.status === status && error.code === code;
const old = { redirectUri: 'https://old.example.test/callback', logoutUri: 'https://old.example.test/', backchannelLogoutUri: 'https://old.example.test/ended' };
const moved = { redirectUri: 'https://new.example.test/callback', logoutUri: 'https://new.example.test/', backchannelLogoutUri: null };
const why = 'Our shop moves to its own web address.';

/** Stands in for the sign-in service's admin API: a PUT changes only the fields it names, as the real one does (application-changes-live-smoke.mjs). */
function signInService() {
  const client: Record<string, unknown> & { attributes: Record<string, string> } = { id: 'c1', clientId: 'moving-app', enabled: true, publicClient: false, secret: 'kept',
    redirectUris: [old.redirectUri], webOrigins: ['https://old.example.test'], attributes: { 'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': old.logoutUri, 'backchannel.logout.url': old.backchannelLogoutUri } };
  const state = { client, down: false, writes: 0, afterWrite: async () => {} };
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    if (state.down) return new Response('', { status: 503 });
    if (init.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as typeof client;
      Object.assign(client, body, { attributes: { ...client.attributes, ...body.attributes } });
      state.writes++; await state.afterWrite();
      return new Response(null, { status: 204 });
    }
    return Response.json(url.includes('?clientId=') ? [client] : client);
  }) as typeof fetch;
  return { state, fetcher };
}

async function fixture(options: { organization?: boolean; admission?: 'authenticated_open' | 'grant_required' } = {}) {
  const database = await openIsolatedDatabase(), { pool } = database;
  const now = Math.floor(Date.now() / 1000), issuer = 'https://changes.fixture.invalid/realms/owned';
  const signIn = async (role?: string) => {
    const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300 };
    const { id } = await new PostgresIdentityStore(pool).resolve(actor);
    if (role) await pool.query('INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,$3)', [id, role, 'test:changes']);
    return { actor, id };
  };
  const owner = await signIn('application_reviewer'), reviewer = await signIn('application_reviewer'), reader = await signIn('support_reader'), stranger = await signIn();
  const organization = options.organization ? await new OrganizationStore(pool).create(owner.id, 'Moving company') : null;
  const proofs = new Map<string, string[][]>(), dns = { down: false };
  const lookupTxt = async (host: string) => { if (dns.down) throw new Error('SERVFAIL'); return proofs.get(host) ?? []; };
  const requested = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'moving-app', name: 'Moving app', ...old,
    visibility: 'discoverable', admission: options.admission ?? 'authenticated_open', ...(organization ? { organizationId: organization.id } : {}) });
  const app = requested.id;
  proofs.set(requested.originVerificationHost, [[requested.originVerificationValue]]);
  await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),origin_verified_host=$2,review_reference='test:changes' WHERE id=$1", [app, requested.originVerificationHost]);
  const operators = new OperatorStore(pool), store = new ApplicationChangeStore(pool, operators, lookupTxt);
  const read = (by = owner) => store.detail(by.id, app, by.actor);
  const ask = async (change: object = {}, by = owner) => { const view = await read(by);
    return store.request(by.id, app, by.actor, { ...view.current, note: why, expectedConfigurationHash: view.application.configurationHash, ...change }); };
  const act = async (action: 'prove' | 'switch' | 'withdraw', by = owner) => { const { change } = await read(by);
    return store[action](by.id, app, by.actor, change!.id, { expectedRevision: change!.revision }); };
  const publish = async () => { const { proof } = (await read()).change!; proofs.set(proof!.host, [[proof!.value]]); };
  const decide = async (decision: 'approve' | 'decline', by = reviewer, note: string | null = decision === 'decline' ? 'That address belongs to someone else.' : null) => {
    const { change } = await read(); return store.decide(by.id, change!.id, { decision, reference: 'test:decision', note, expectedRevision: change!.revision }, by.actor); };
  const { state: service, fetcher } = signInService();
  const tick = async () => { await pool.query("UPDATE application_change_requests SET next_attempt_at=clock_timestamp() WHERE status='switching'");
    return applicationChangesTick({ pool, base: 'http://127.0.0.1:8080', fetcher, lookupTxt }, async () => 'token'); };
  const registered = async () => (await pool.query<{ redirect_uri: string; admission: string }>('SELECT redirect_uri,admission FROM applications WHERE id=$1', [app])).rows[0]!;
  const approvedMove = async (change: object = {}) => { await ask({ ...moved, ...change }); await publish(); await act('prove'); await decide('approve'); };
  return { ...database, owner, reviewer, reader, stranger, app, operators, store, organization, proofs, dns, read, ask, act, publish, decide, service, tick, registered, approvedMove };
}

test('a new address is proved, reviewed and switched, and the old one works until then', live, async () => {
  const f = await fixture();
  try {
    await f.pool.query("INSERT INTO application_launches(application_id,launch_url,revision,updated_by,reference) VALUES($1,'https://old.example.test/start',1,$2,'test:launch')", [f.app, f.owner.id]);
    let view = await f.ask({ ...moved, admission: 'grant_required' });
    assert.deepEqual([view.change!.status, view.change!.proof!.host, view.change!.proof!.checkedAt], ['requested', '_accesslobby-verify.new.example.test', null]);
    assert.equal(view.current.redirectUri, old.redirectUri);
    await assert.rejects(f.ask(moved), fails(409, 'application_change_open'));
    const waiting = async () => (await new OperatorWaitingStore(f.operators).summary(f.reader.id, f.reader.actor)).queues.find(queue => queue.queue === 'changes')!.count;
    assert.equal(await waiting(), 0, 'nothing for an operator before the proof');

    // No proof, no approval.
    await assert.rejects(f.act('prove'), fails(409, 'origin_proof_missing'));
    await assert.rejects(f.decide('approve'), fails(409, 'origin_proof_required'));
    f.dns.down = true;
    await assert.rejects(f.act('prove'), fails(503, 'origin_verification_unavailable'));
    f.dns.down = false; await f.publish(); view = await f.act('prove');
    assert.ok(view.change!.proof!.checkedAt);
    assert.equal(await waiting(), 1);

    // Only a reviewer who neither asked nor owns the app decides.
    await assert.rejects(f.decide('approve', f.owner), fails(403, 'independent_reviewer_required'));
    await assert.rejects(f.decide('approve', f.reader), fails(403, 'operator_access_denied'));
    const listed = await f.store.list(f.reviewer.id, f.reviewer.actor);
    assert.deepEqual(listed.changes.map(change => [change.canDecide, change.application.name, change.to.redirectUri]), [[true, 'Moving app', moved.redirectUri]]);
    assert.equal((await f.store.list(f.owner.id, f.owner.actor)).changes[0]!.canDecide, false);
    assert.equal((await f.decide('approve')).status, 'approved');
    assert.deepEqual(await f.registered(), { redirect_uri: old.redirectUri, admission: 'authenticated_open' });
    assert.deepEqual([(await f.tick()).change, f.service.writes], ['idle', 0], 'nothing moves before the owner says so');

    // The owner chooses the moment. A failing service changes nothing and is tried again.
    await f.act('switch');
    await assert.rejects(f.act('withdraw'), fails(409, 'application_change_switching'));
    f.service.down = true;
    assert.deepEqual(await f.tick(), { change: 'waiting', applicationId: f.app, problem: 'sign_in_service_unavailable' });
    assert.equal((await f.registered()).redirect_uri, old.redirectUri);
    f.service.down = false;
    assert.deepEqual(await f.tick(), { change: 'in_place', applicationId: f.app });
    const { client } = f.service;
    assert.deepEqual([client.redirectUris, client.webOrigins, client.attributes['post.logout.redirect.uris'], client.attributes['backchannel.logout.url']],
      [[moved.redirectUri], ['https://new.example.test'], moved.logoutUri, '']);
    assert.deepEqual([client.enabled, client.publicClient, client.secret, client.attributes['pkce.code.challenge.method']], [true, false, 'kept', 'S256']);
    assert.deepEqual(await f.registered(), { redirect_uri: moved.redirectUri, admission: 'grant_required' });
    view = await f.read();
    assert.deepEqual([view.change!.status, view.current.backchannelLogoutUri, view.change!.problem], ['done', null, null]);
    assert.equal((await f.pool.query('SELECT launch_url FROM application_launches WHERE application_id=$1', [f.app])).rows[0].launch_url, 'https://new.example.test/start');
    const { prerequisites } = await new ApplicationReadinessStore(f.pool, f.operators).detail(f.reviewer.id, f.app, f.reviewer.actor);
    assert.deepEqual([prerequisites.recordedOriginProof.matchesCallback, prerequisites.review!.configurationMatches, prerequisites.review!.independent], [true, true, true]);
    assert.deepEqual((await f.pool.query("SELECT action FROM application_events WHERE application_id=$1 AND action LIKE 'application.change%' ORDER BY id", [f.app])).rows.map(row => row.action),
      ['requested', 'address_proved', 'approved', 'started', 'in_place'].map(step => `application.change_${step}`));
    // An ended request is a record, and the owner can ask again.
    await assert.rejects(f.pool.query("UPDATE application_change_requests SET problem='application_changed'"), /cannot change/);
    assert.equal((await f.ask({ admission: 'authenticated_open' })).change!.status, 'requested');
  } finally { await f.close(); }
});

test('a new entry rule needs no DNS record and starts at the approval', live, async () => {
  const f = await fixture();
  try {
    await f.pool.query('INSERT INTO application_members(application_id,person_id) VALUES($1,$2),($1,$3)', [f.app, f.stranger.id, f.owner.id]);
    await f.pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$2)", [f.app, f.owner.id]);
    assert.equal((await f.read()).peopleWithoutGrant, 1);
    const view = await f.ask({ admission: 'grant_required' });
    assert.equal(view.change!.proof, null);
    await assert.rejects(f.act('prove'), fails(409, 'application_change_moved_on'));
    const apps = new ApplicationStore(f.pool, []);
    await apps.entry(f.stranger.id, 'moving-app');
    assert.equal((await f.decide('approve')).status, 'done');
    await assert.rejects(apps.entry(f.stranger.id, 'moving-app'), fails(403, 'application_entry_denied'));
    await apps.entry(f.owner.id, 'moving-app');
    assert.deepEqual([await f.registered(), f.service.writes], [{ redirect_uri: old.redirectUri, admission: 'grant_required' }, 0]);
  } finally { await f.close(); }
});

test('requests that make no sense, and people who do not manage the app, are refused', live, async () => {
  const f = await fixture({ organization: true });
  try {
    await assert.rejects(f.ask(), fails(400, 'application_change_empty'));
    await assert.rejects(f.ask({ ...moved, note: 'short' }), fails(400, 'invalid_application_change_note'));
    await assert.rejects(f.ask({ ...moved, logoutUri: 'https://elsewhere.example.test/' }), fails(400, 'application_origin_mismatch'));
    await assert.rejects(f.ask({ redirectUri: 'http://localhost/callback', logoutUri: 'http://localhost/', backchannelLogoutUri: null }), fails(409, 'public_domain_required'));
    await assert.rejects(f.ask({ ...moved, expectedConfigurationHash: '0'.repeat(64) }), fails(409, 'application_changed'));
    await assert.rejects(f.ask({ ...moved, visibility: 'hidden' }), fails(400, 'invalid_application_change'));
    await assert.rejects(f.read(f.stranger), fails(404, 'application_not_found'));
    // An operator who also manages the organization is not independent.
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [f.organization!.id, f.reviewer.id]);
    await f.ask({ admission: 'grant_required' });
    await assert.rejects(f.decide('approve'), fails(403, 'independent_reviewer_required'));
    await f.pool.query('UPDATE organization_memberships SET role=\'member\' WHERE person_id=$1', [f.reviewer.id]);
    // A refusal always says why.
    await assert.rejects(f.decide('decline', f.reviewer, null), fails(400, 'invalid_application_change_note'));
    assert.equal((await f.decide('decline')).status, 'declined');
    assert.deepEqual([(await f.read()).change!.reviewNote, (await f.registered()).admission], ['That address belongs to someone else.', 'authenticated_open']);
    // Another path on the same host keeps the DNS record it has.
    await f.ask({ redirectUri: 'https://old.example.test/new-callback' });
    assert.ok((await f.act('prove')).change!.proof!.checkedAt);
    assert.equal((await f.act('withdraw')).change!.status, 'withdrawn');
    await f.pool.query("UPDATE applications SET status='suspended',suspended_at=now(),suspension_reference='test:suspended' WHERE id=$1", [f.app]);
    assert.equal((await f.read()).canChange, false);
    await assert.rejects(f.ask(moved), fails(409, 'application_change_unavailable'));
  } finally { await f.close(); }
});

test('a switch that cannot finish puts the sign-in service back and tells the owner', live, async () => {
  const f = await fixture();
  try {
    await f.approvedMove();
    // The DNS record went away after the approval.
    const host = '_accesslobby-verify.new.example.test', record = f.proofs.get(host)!;
    f.proofs.delete(host); await f.act('switch');
    assert.equal((await f.tick()).problem, 'address_proof_missing');
    assert.deepEqual([(await f.read()).change!.status, (await f.read()).change!.problem, f.service.writes], ['approved', 'address_proof_missing', 0]);

    // DNS that does not answer is tried four times, then handed back.
    await f.act('switch'); f.dns.down = true;
    for (let i = 0; i < 3; i++) assert.equal((await f.tick()).change, 'waiting');
    assert.deepEqual(await f.tick(), { change: 'stopped', applicationId: f.app, problem: 'address_proof_unavailable' });
    f.dns.down = false; f.proofs.set(host, record);

    // The reviewer loses the role while the client is being written: back to the old address, and a new review.
    await f.act('switch');
    f.service.afterWrite = async () => { f.service.afterWrite = async () => {}; await f.pool.query("UPDATE platform_operator_roles SET revoked_at=now(),revoke_reference='test:revoked',grant_version=grant_version+1 WHERE person_id=$1", [f.reviewer.id]); };
    assert.equal((await f.tick()).problem, 'review_not_current');
    assert.deepEqual([f.service.client.redirectUris, f.service.writes], [[old.redirectUri], 2]);
    assert.equal(f.service.client.attributes['backchannel.logout.url'], old.backchannelLogoutUri);
    const view = await f.read();
    assert.deepEqual([view.change!.status, view.change!.problem, !!view.change!.proof!.checkedAt], ['requested', 'review_not_current', true]);
    assert.equal((await f.registered()).redirect_uri, old.redirectUri);
    await f.pool.query("UPDATE platform_operator_roles SET revoked_at=NULL,revoke_reference=NULL,grant_version=grant_version+1 WHERE person_id=$1", [f.reviewer.id]);
    await f.decide('approve');

    // The app is suspended while the client is being written: nothing switches it back on.
    await f.act('switch');
    f.service.afterWrite = async () => { f.service.afterWrite = async () => {}; f.service.client.enabled = false;
      await f.pool.query("UPDATE applications SET status='suspended',suspended_at=now(),suspension_reference='test:suspended' WHERE id=$1", [f.app]); };
    assert.equal((await f.tick()).problem, 'application_changed');
    assert.deepEqual([f.service.client.redirectUris, f.service.client.enabled, (await f.registered()).redirect_uri], [[old.redirectUri], false, old.redirectUri]);
    await assert.rejects(f.act('switch'), fails(409, 'application_changed'));
    assert.equal((await f.act('withdraw')).change!.status, 'withdrawn');
  } finally { await f.close(); }
});

test('a lost answer from the sign-in service is finished on the next pass, and a client set by hand is left alone', live, async () => {
  const f = await fixture();
  try {
    await f.approvedMove(); await f.act('switch');
    f.service.afterWrite = async () => { f.service.afterWrite = async () => {}; throw new Error('connection lost'); };
    assert.equal((await f.tick()).change, 'waiting');
    assert.deepEqual([f.service.client.redirectUris, (await f.registered()).redirect_uri], [[moved.redirectUri], old.redirectUri]);
    assert.equal((await f.tick()).change, 'in_place');
    assert.deepEqual([f.service.writes, (await f.registered()).redirect_uri], [1, moved.redirectUri]);

    const { state, fetcher } = signInService();
    state.client.redirectUris = ['https://by-hand.example.test/callback'];
    await assert.rejects(moveClient('http://127.0.0.1:8080', 'token', 'moving-app', old, moved, fetcher), ClientAddressesDiffer);
    assert.equal(state.writes, 0);
  } finally { await f.close(); }
});
