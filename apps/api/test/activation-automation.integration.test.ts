import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { JWTPayload } from 'jose';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationStore } from '../src/applications.js';
import { ApplicationReviewStore } from '../src/application-reviews.js';
import { OperatorStore } from '../src/operators.js';
import { ActivationJobStore } from '../src/activation-jobs.js';
import { representation } from '../src/provision-app.js';
import { parseClientSecret, parseHourlyLimit, tick, workerClientId, workerRoles, workerToken, type WorkerConfig } from '../src/activation-service.js';

const enabled = { skip: !process.env.TEST_DATABASE_URL };
const issuer = 'https://iam.example.test/realms/accesslobby-first-party';
const adminAudience = 'https://iam.example.test/admin/realms/accesslobby-first-party';
const secret = 'a'.repeat(40);

function claims(overrides: Partial<JWTPayload> = {}): JWTPayload {
  const now = Math.floor(Date.now() / 1000);
  return { iss: issuer, aud: adminAudience, azp: workerClientId, sub: 'service-account', iat: now, exp: now + 120,
    resource_access: { 'realm-management': { roles: [...workerRoles] } }, ...overrides };
}

async function fixture() {
  const database = await openIsolatedDatabase(), { pool } = database;
  const owner = randomUUID(), reviewer = randomUUID(), operator = randomUUID(), reader = randomUUID();
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, reviewer, operator, reader]]);
  await pool.query(`INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES
    ($1,'application_reviewer','automation-reviewer'),($2,'application_operator','automation-operator'),($3,'support_reader','automation-reader')`,
  [reviewer, operator, reader]);
  const proofs = new Map<string, string[][]>();
  const lookupTxt = async (host: string) => proofs.get(host) ?? [];
  const apps = new ApplicationStore(pool, [], lookupTxt), operators = new OperatorStore(pool);
  const reviews = new ApplicationReviewStore(pool, operators), jobs = new ActivationJobStore(pool, operators);
  const requested = await apps.request(owner, { clientId: `automation-${randomUUID()}`, name: 'Automation fixture',
    redirectUri: 'https://automation.example.test/callback', logoutUri: 'https://automation.example.test/', visibility: 'hidden', admission: 'grant_required' });
  proofs.set(requested.originVerificationHost, [[requested.originVerificationValue]]);
  await apps.verifyOrigin(owner, requested.id);
  const detail = await reviews.detail(reviewer, requested.id);
  const reviewReference = 'automation-independent-review';
  await reviews.record(reviewer, requested.id, { decision: 'approved', reference: reviewReference, configurationHash: detail.application.configurationHash });
  const input = { configurationHash: detail.application.configurationHash, reviewReference };
  let client: ReturnType<typeof representation> | undefined, tokenRequests = 0, tokenStatus = 200;
  const bearers: string[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    assert.equal(init?.redirect, 'error');
    if (path.endsWith('/protocol/openid-connect/token')) {
      tokenRequests++;
      const form = new URLSearchParams(String(init?.body));
      assert.equal(form.get('grant_type'), 'client_credentials');
      assert.equal(form.get('client_id'), workerClientId);
      if (tokenStatus !== 200 || form.get('client_secret') !== secret) return new Response(null, { status: tokenStatus === 200 ? 401 : tokenStatus });
      return Response.json({ access_token: `worker-token-${tokenRequests}`, expires_in: 120, token_type: 'Bearer' });
    }
    bearers.push(String((init?.headers as Record<string, string>)?.authorization));
    if (path.includes('?clientId=')) return Response.json(client ? [{ id: 'fixture-client', clientId: client.clientId }] : []);
    if (init?.method === 'POST') { client = JSON.parse(String(init.body)); return new Response(null, { status: 201 }); }
    if (path.endsWith('/protocol-mappers/models')) return Response.json(client?.protocolMappers);
    return Response.json({ ...client, id: 'fixture-client' });
  }) as typeof fetch;
  let payload = claims();
  const config = (overrides: Partial<WorkerConfig> = {}): WorkerConfig => ({ pool, issuer, base: 'http://iam:8080', clientSecret: secret,
    hourlyLimit: 6, fetcher, lookupTxt, verifyToken: async () => payload, ...overrides });
  return { ...database, owner, reviewer, operator, reader, apps, jobs, requested, input, config,
    setPayload: (value: JWTPayload) => { payload = value; }, setTokenStatus: (value: number) => { tokenStatus = value; },
    state: () => ({ client, tokenRequests, bearers: [...bearers] }) };
}

const count = async (pool: { query: (sql: string) => Promise<{ rows: Array<{ count: string }> }> }, action: string) =>
  Number((await pool.query(`SELECT count(*) FROM operator_audit_events WHERE action='${action}'`)).rows[0]!.count);

test('worker configuration refuses weak secrets and unbounded limits', () => {
  assert.equal(parseClientSecret(undefined), null);
  assert.equal(parseClientSecret(''), null);
  assert.throws(() => parseClientSecret('short'), /32 to 256/);
  assert.throws(() => parseClientSecret(`${'a'.repeat(40)} `), /URL-safe/);
  assert.equal(parseHourlyLimit(undefined), 6);
  assert.equal(parseHourlyLimit('60'), 60);
  for (const bad of ['0', '61', '-1', '6.5', '06']) assert.throws(() => parseHourlyLimit(bad), /1 to 60/);
});

test('a queued job activates automatically with the worker service account, once, and is recorded', enabled, async () => {
  const f = await fixture(); try {
    assert.deepEqual(await tick(f.config()), { state: 'idle', outcome: 'idle' });
    assert.equal(f.state().tokenRequests, 0, 'no sign-in while the queue is empty');
    const queued = await f.jobs.enqueue(f.operator, f.requested.id, f.input);
    const result = await tick(f.config());
    assert.equal(result.outcome, 'succeeded'); assert.equal(result.jobId, queued.job.id);
    const job = (await f.jobs.detail(f.reader, queued.job.id)).job;
    assert.equal(job.status, 'succeeded'); assert.equal(job.applicationStatus, 'active'); assert.equal(job.attempt, 1);
    assert.equal(f.state().client?.clientId, f.requested.clientId);
    assert(f.state().bearers.every(value => value === 'Bearer worker-token-1'));
    assert.equal(await count(f.pool, 'application.activation_job.automatic_run'), 1);
    assert.equal(await count(f.pool, 'application.activation_job.succeeded'), 1);
    assert.deepEqual(await tick(f.config()), { state: 'idle', outcome: 'idle' }, 'a finished job never runs again');
    const listed = await f.jobs.list(f.reader);
    assert.equal(listed.automation.enabled, true); assert.equal(listed.automation.worker.state, 'idle');
    assert.equal(listed.automation.worker.runsLastHour, 1); assert.equal(listed.automation.worker.hourlyLimit, 6);
    assert(!JSON.stringify(listed).includes('worker-token'));
  } finally { await f.close(); }
});

test('switch off, missing credential, IAM refusal and wrong permissions never claim the job', enabled, async () => {
  const f = await fixture(); try {
    const queued = await f.jobs.enqueue(f.operator, f.requested.id, f.input);
    const attempt = async () => (await f.jobs.detail(f.reader, queued.job.id)).job;
    // Turning off needs no step-up; turning on does.
    const off = await f.jobs.changeAutomation(f.operator, { enabled: false, reference: 'pause-for-check', expectedVersion: '1' });
    assert.equal(off.changed, true); assert.equal(off.automation.enabled, false); assert.equal(off.automation.version, '2');
    assert.deepEqual(await tick(f.config()), { state: 'paused' });
    await assert.rejects(f.jobs.changeAutomation(f.operator, { enabled: true, reference: 'resume-after-check', expectedVersion: '2' }, { subject: f.operator, acr: '1' } as never), /operator_step_up_required/);
    assert.deepEqual(await tick(f.config({ clientSecret: null })), { state: 'paused' });
    const on = await f.jobs.changeAutomation(f.operator, { enabled: true, reference: 'resume-after-check', expectedVersion: '2' });
    assert.equal(on.automation.enabled, true);
    assert.deepEqual(await tick(f.config({ clientSecret: null })), { state: 'not_set_up' });
    f.setTokenStatus(503);
    assert.deepEqual(await tick(f.config()), { state: 'iam_unavailable' });
    f.setTokenStatus(200);
    f.setPayload(claims({ resource_access: { 'realm-management': { roles: [...workerRoles, 'manage-users'] } } }));
    assert.deepEqual(await tick(f.config()), { state: 'iam_unavailable' }, 'a wider grant is refused, not used');
    f.setPayload(claims({ azp: 'some-other-client' }));
    assert.deepEqual(await tick(f.config()), { state: 'iam_unavailable' });
    f.setPayload(claims({ exp: Math.floor(Date.now() / 1000) + 3600 }));
    assert.deepEqual(await tick(f.config()), { state: 'iam_unavailable' }, 'long-lived tokens are refused');
    const job = await attempt();
    assert.equal(job.status, 'queued'); assert.equal(job.attempt, 0, 'no attempt was spent');
    assert.equal(f.state().client, undefined);
    assert.equal(await count(f.pool, 'application.activation_job.automatic_run'), 0);
    assert.equal(await count(f.pool, 'operator.activation_automation.disabled'), 1);
    assert.equal(await count(f.pool, 'operator.activation_automation.enabled'), 1);
    f.setPayload(claims());
    assert.equal((await tick(f.config())).outcome, 'succeeded');
  } finally { await f.close(); }
});

test('the hourly limit stops automatic runs and the console reports it', enabled, async () => {
  const f = await fixture(); try {
    const queued = await f.jobs.enqueue(f.operator, f.requested.id, f.input);
    await f.pool.query(`INSERT INTO operator_audit_events(action,target_type,target_id,reference)
      SELECT 'application.activation_job.automatic_run','activation_job',$1,'earlier-run' FROM generate_series(1,2)`, [randomUUID()]);
    assert.deepEqual(await tick(f.config({ hourlyLimit: 2 })), { state: 'limited' });
    assert.equal((await f.jobs.detail(f.reader, queued.job.id)).job.attempt, 0);
    const listed = await f.jobs.list(f.reader);
    assert.equal(listed.automation.worker.state, 'limited'); assert.equal(listed.automation.worker.runsLastHour, 2);
    assert.equal((await tick(f.config({ hourlyLimit: 3 }))).outcome, 'succeeded');
  } finally { await f.close(); }
});

test('only current application operators change the switch, with fresh versions', enabled, async () => {
  const f = await fixture(); try {
    for (const actor of [f.reader, f.reviewer, f.owner]) {
      await assert.rejects(f.jobs.changeAutomation(actor, { enabled: false, reference: 'not-allowed', expectedVersion: '1' }), /operator_access_denied/);
    }
    for (const body of [{ enabled: 'false', reference: 'bad-body', expectedVersion: '1' }, { enabled: false, reference: 'x', expectedVersion: '1' },
      { enabled: false, reference: 'bad-body', expectedVersion: '0' }, { enabled: false, reference: 'bad-body', expectedVersion: '1', extra: true }]) {
      await assert.rejects(f.jobs.changeAutomation(f.operator, body), /invalid_automation_change/);
    }
    assert.equal((await f.jobs.changeAutomation(f.operator, { enabled: true, reference: 'already-on', expectedVersion: '1' })).changed, false);
    assert.equal((await f.jobs.changeAutomation(f.operator, { enabled: false, reference: 'stop-now', expectedVersion: '1' })).changed, true);
    assert.equal((await f.jobs.changeAutomation(f.operator, { enabled: false, reference: 'stop-now', expectedVersion: '1' })).changed, false, 'identical retry');
    await assert.rejects(f.jobs.changeAutomation(f.operator, { enabled: true, reference: 'stale-write', expectedVersion: '1' }), /stale_automation_change/);
    // A stale worker report reads as not running.
    await f.pool.query("UPDATE activation_automation_setting SET worker_seen_at=now()-interval '10 minutes',worker_state='idle'");
    assert.equal((await f.jobs.list(f.reader)).automation.worker.state, 'not_running');
  } finally { await f.close(); }
});

test('worker token check refuses refresh tokens and non-internal IAM addresses', async () => {
  const base = { pool: undefined as never, issuer, clientSecret: secret, hourlyLimit: 6, verifyToken: async () => claims() };
  const answer = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;
  await assert.rejects(workerToken({ ...base, base: 'http://iam:8080', fetcher: answer({ access_token: 'x', expires_in: 120, refresh_token: 'r' }) }), /without refresh/);
  await assert.rejects(workerToken({ ...base, base: 'http://iam:8080', fetcher: answer({ access_token: 'x', expires_in: 3600 }) }), /without refresh/);
  await assert.rejects(workerToken({ ...base, base: 'https://iam.example.test', fetcher: answer({}) }), /IAM_INTERNAL_URL/);
  assert.equal(await workerToken({ ...base, base: 'http://iam:8080', fetcher: answer({ access_token: 'ok-token', expires_in: 120 }) }), 'ok-token');
});
