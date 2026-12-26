import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationChangeStore } from '../src/application-changes.js';
import { OperatorStore } from '../src/operators.js';
import { companyAccessFixture } from './company-access-fixture.js';
import { dailyTestLimit, openTestLimit, TestApplicationStore, testApplicationsTick } from '../src/test-applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

/** Only what the private worker uses of the sign-in service. */
function signInService() {
  const clients = new Map<string, any>(); let down = false;
  const fetcher = (async (input: any, init: any = {}) => {
    if (down) return new Response(null, { status: 503 });
    const url = new URL(String(input)), rest = url.pathname.split('/clients')[1] ?? '', id = decodeURIComponent(rest.split('/')[1] ?? '');
    if (init.method === 'POST') { const body = JSON.parse(init.body); clients.set(body.clientId, { ...body, id: body.clientId }); return new Response(null, { status: 201 }); }
    if (init.method === 'PUT') { clients.set(id, { ...clients.get(id), ...JSON.parse(init.body) }); return new Response(null, { status: 204 }); }
    if (rest.endsWith('/protocol-mappers/models')) return Response.json(clients.get(id).protocolMappers);
    if (id) return Response.json(clients.get(id));
    const found = clients.get(url.searchParams.get('clientId')!); return Response.json(found ? [found] : []);
  }) as typeof fetch;
  return { clients, fetcher, stop: (value: boolean) => { down = value; } };
}

test('TST-001: a test app works at once, only on the maker’s own computer, and never becomes a live app', async () => {
  const f = await companyAccessFixture(); try {
    const issuer = 'https://iam.tests.example.test/realms/private', seconds = Math.floor(Date.now() / 1000);
    const signIn = async (personId: string): Promise<AuthenticatedSubject> => {
      const subject = randomUUID();
      await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, subject, personId]);
      return { issuer, subject, client: 'accesslobby-web', sid: randomUUID(), issuedAt: seconds - 1, expiresAt: seconds + 300 };
    };
    const auth = await signIn(f.james), other = await signIn(f.bOwner), store = new TestApplicationStore(f.pool), service = signInService();
    const tick = async () => {
      await f.pool.query("UPDATE test_applications SET next_attempt_at=now()-interval '1 second'");
      return (await testApplicationsTick({ pool: f.pool, base: 'http://127.0.0.1:8080', fetcher: service.fetcher }, async () => 'token')).test;
    };
    const local = { name: 'Orders', redirectUri: 'http://localhost:3000/callback' };
    for (const redirectUri of ['https://orders.example.test/callback', 'http://localhost.example.test/cb', 'http://orders.example.test/cb', 'https://localhost/cb']) {
      await assert.rejects(store.create(f.james, { ...local, redirectUri }, auth), (error: any) => ['test_address_not_local', 'invalid_application_url'].includes(error?.code), redirectUri);
    }
    await assert.rejects(store.create(f.james, { ...local, logoutUri: 'http://127.0.0.1:3000/' }, auth), code(400, 'application_origin_mismatch'));
    await assert.rejects(store.create(f.james, { ...local, organizationId: f.companyA.id }, auth), code(400, 'invalid_test_application'));

    const { test: made } = await store.create(f.james, local, auth);
    assert.deepEqual([made.name, made.logoutUri, made.state], ['Orders (test)', 'http://localhost:3000/', 'preparing']);
    assert.match(made.clientId, /^test-[a-f0-9]{16}$/);
    service.stop(true); assert.equal(await tick(), 'waiting');
    service.stop(false); assert.equal(await tick(), 'on'); assert.equal(await tick(), 'idle');
    const client = service.clients.get(made.clientId);
    assert.deepEqual([client.enabled, client.publicClient, client.redirectUris, client.attributes['pkce.code.challenge.method']], [true, true, [local.redirectUri], 'S256']);
    assert.equal((await store.list(f.james, auth)).tests[0]?.state, 'ready');
    // An earlier migration, which runs again at every install, asks a check time of every active app. Without a host it proves nothing.
    assert.deepEqual((await f.pool.query('SELECT origin_verified_at IS NOT NULL AS checked,origin_verified_host AS host FROM applications WHERE id=$1', [made.id])).rows, [{ checked: true, host: null }]);

    // Real entry decisions: the maker enters, a stranger does not.
    const enter = async (person: string, as: AuthenticatedSubject) => f.apps.entry(person, made.clientId, { ...as, client: made.clientId });
    assert.equal((await enter(f.james, auth)).admitted, true);
    await assert.rejects(enter(f.bOwner, other), code(403, 'application_entry_denied'));
    assert.deepEqual((await store.list(f.bOwner, other)).tests, []);
    await assert.rejects(store.end(f.bOwner, made.id, other), code(404, 'application_not_found'));

    // CHG-001 is for live apps: a test app has no address to move.
    const changes = new ApplicationChangeStore(f.pool, new OperatorStore(f.pool)), page = await changes.detail(f.james, made.id, auth);
    assert.equal(page.canChange, false);
    await assert.rejects(changes.request(f.james, made.id, auth, { redirectUri: 'https://orders.example.com/cb', logoutUri: 'https://orders.example.com/', backchannelLogoutUri: null,
      admission: 'grant_required', note: 'We are moving to a real address.', expectedConfigurationHash: page.application.configurationHash }), code(409, 'application_change_unavailable'));

    // The database itself refuses to turn it into something else.
    for (const change of ["redirect_uri='https://orders.example.test/cb'", "logout_uri='https://orders.example.test/'", "visibility='discoverable'", "admission='authenticated_open'", 'test_only=false']) {
      await assert.rejects(f.pool.query(`UPDATE applications SET ${change} WHERE id=$1`, [made.id]), change);
    }
    await store.end(f.james, made.id, auth); await store.end(f.james, made.id, auth);
    await assert.rejects(enter(f.james, auth), code(401, 'session_ended'));
    assert.equal(await tick(), 'off'); assert.equal(await tick(), 'idle');
    assert.equal(service.clients.get(made.clientId).enabled, false);
    assert.deepEqual((await store.list(f.james, auth)).tests, []);

    // Ended before the worker came by: nothing is ever switched on.
    const early = (await store.create(f.james, local, auth)).test;
    await store.end(f.james, early.id, auth);
    assert.equal(await tick(), 'off'); assert.equal(service.clients.has(early.clientId), false);

    const many = await Promise.allSettled(Array.from({ length: openTestLimit + 2 }, () => store.create(f.james, local, auth)));
    assert.equal(many.filter(result => result.status === 'fulfilled').length, openTestLimit, 'two requests together cannot pass the limit');
    for (const { id } of (await store.list(f.james, auth)).tests) await store.end(f.james, id, auth);
    for (let left = dailyTestLimit - openTestLimit - 2; left > 0; left--) await store.end(f.james, (await store.create(f.james, local, auth)).test.id, auth);
    await assert.rejects(store.create(f.james, local, auth), code(429, 'test_applications_today'));
  } finally { await f.close(); }
});
