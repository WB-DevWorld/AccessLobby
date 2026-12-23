import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import type { Pool } from 'pg';
import { AiSpending, aiSetting, monthlyCeilingUsd, notBilled, requestCost, reserveMicros, spentThisMonth } from '../src/ai-spending.js';
import { ApplicationDirectoryStore } from '../src/application-directory.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { failureReason, tick } from '../src/description-service.js';
import type { Ask } from '../src/description-writer.js';
import { DescriptionQueue } from '../src/long-descriptions.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { parseAiQuery, PlatformAiStore } from '../src/platform-ai.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const denied = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const never: Ask = async () => assert.fail('the AI must not be asked');
const apiError = (status: number, message = 'secret detail') => Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, new Headers());
const quote = 'Lunch finder shows kitchens near you and you choose a dish and a time';
const usage = { input_tokens: 100_000, output_tokens: 5_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: { web_search_requests: 2 } };

/** Answers like the provider: research that quotes the site, then a check that agrees. */
const answering = (site: string): Ask => async params => {
  const sentences = ['Lunch finder shows kitchens near you.', 'People choose a dish.', 'People choose a time.'].map(text => ({ text, url: site, quote }));
  const value = 'tools' in params && params.tools ? { paragraphs: [{ sentences }] } : { results: [1, 2, 3].map(number => ({ number, supported: true })) };
  return { model: 'claude-opus-5-6', stop_reason: 'end_turn', usage, content: [{ type: 'web_fetch_tool_result', tool_use_id: 'x', content: { type: 'web_fetch_result', url: site,
    content: { type: 'document', title: 'Lunch', source: { type: 'text', data: quote } } } }, { type: 'text', text: JSON.stringify(value) }] } as never;
};

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `ai-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://directory.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://directory.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function fixture() {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool, true), owner = await person(pool);
  const staff: Record<string, string> = {};
  for (const role of ['platform_owner', 'platform_admin', 'application_operator', 'support_reader', 'identity_operator', 'application_reviewer'] as const) {
    staff[role] = (await person(pool)).id; await manageOperatorRole(pool, staff[role]!, 'grant', role, 'ai-fixture');
  }
  const listed = async (name: string) => {
    const id = randomUUID(), clientId = `ai-${id.slice(0, 8)}`, site = `https://${clientId}.example.org/`;
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
        activated_at,origin_verified_at,origin_verified_host)
      VALUES($1,$2,$3,$4,$5,$6,'discoverable','authenticated_open','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
    [id, clientId, name, owner.id, `${site}callback`, site]);
    await directory.change(owner.id, id, { description: 'Order lunch from places near you.', listed: true, expectedVersion: '0' }, owner.actor);
    return { id, site };
  };
  const requests = async () => (await pool.query<{ state: string; cost: number }>('SELECT state,cost_micros::int AS cost FROM ai_requests ORDER BY started_at')).rows;
  return { pool, close, directory, owner, staff, listed, requests, queue: new DescriptionQueue(pool), spending: new AiSpending(pool), ai: new PlatformAiStore(pool, new OperatorStore(pool)),
    again: () => pool.query('UPDATE application_description_jobs SET not_before=now()') };
}

test('a request costs what the provider charges, and never less than that', () => {
  const cost = (model: string, change: object = {}) => requestCost({ model, usage: { ...usage, ...change } } as never)?.micros;
  // 100,000 in at $4, 5,000 out at $20, two searches at one cent.
  assert.equal(cost('claude-opus-5-6'), 400_000 + 100_000 + 20_000);
  assert.equal(cost('claude-opus-5-6', { cache_read_input_tokens: 10_000 }), 522_000);
  assert.equal(cost('claude-opus-4-8'), 500_000 + 125_000 + 20_000);
  assert.equal(cost('a-model-not-in-the-list'), 1_000_000 + 250_000 + 20_000);
  const tokens = { input_tokens: 100_000, output_tokens: 5_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  assert.equal(cost('claude-opus-4-8', { iterations: [{ type: 'message', model: 'claude-opus-5-6', ...tokens }, { type: 'fallback_message', model: 'claude-opus-4-8', ...tokens }] }),
    500_000 + 625_000 + 20_000, 'a model that refused and handed over is billed too');
  assert.equal(requestCost({ model: 'claude-opus-5-6', usage: {} } as never), null);
  assert.deepEqual([apiError(429), new Anthropic.APIConnectionError({ message: 'x' }), new Anthropic.APIConnectionTimeoutError(), new Anthropic.AnthropicError('cut'), new Error('x')].map(notBilled),
    [true, true, false, false, false]);
  assert.deepEqual([apiError(401), apiError(403), apiError(429), apiError(529), apiError(503), apiError(500), apiError(400, 'Your credit balance is too low'), apiError(400), new Error('secret')].map(failureReason),
    ['provider_refused_key', 'provider_refused_key', 'provider_rate_limit', 'provider_overloaded', 'provider_overloaded', 'provider_unavailable', 'provider_no_credit', 'provider_unavailable', 'unexpected']);
});

test('the console query is bounded', () => {
  const id = randomUUID();
  assert.deepEqual(parseAiQuery({}), { state: null, after: null });
  assert.deepEqual(parseAiQuery({ state: 'failed', after: id }), { state: 'failed', after: id });
  for (const bad of [{ state: 'done' }, { state: ['failed'] }, { after: 'x' }, { q: 'x' }]) assert.throws(() => parseAiQuery(bad), denied(400, 'invalid_admin_query'));
});

test('operators switch AI off, and can lower the monthly limit but never raise it above the ceiling', live, async () => {
  const f = await fixture();
  try {
    const lunch = await f.listed('Lunch'), off = { enabled: false, monthlyLimitUsd: monthlyCeilingUsd, reference: 'ai-off-001', expectedVersion: '0' };
    assert.deepEqual((await f.ai.detail(f.staff.support_reader!, {})).setting, { enabled: true, monthlyLimitUsd: 20, ceilingUsd: 20, version: '0', reference: null, changedAt: null });
    await assert.rejects(f.ai.detail(f.owner.id, {}), denied(403, 'operator_access_denied'));
    for (const id of [f.owner.id, f.staff.support_reader!, f.staff.identity_operator!, f.staff.application_reviewer!]) {
      await assert.rejects(f.ai.changeSetting(id, off), denied(403, 'operator_access_denied'));
      await assert.rejects(f.ai.retry(id, lunch.id, { reference: 'retry-001' }), denied(403, 'operator_access_denied'));
    }
    const weak = { client: 'accesslobby-web', acr: '1' } as unknown as AuthenticatedSubject;
    await assert.rejects(f.ai.changeSetting(f.staff.platform_owner!, off, weak), denied(403, 'operator_step_up_required'));
    await assert.rejects(f.ai.retry(f.staff.platform_owner!, lunch.id, { reference: 'retry-001' }, weak), denied(403, 'operator_step_up_required'));
    for (const body of [null, {}, { ...off, enabled: 'no' }, { ...off, reference: 'a b' }, { ...off, extra: 1 }, { ...off, monthlyLimitUsd: 2.5 }, { ...off, expectedVersion: '-1' }]) {
      await assert.rejects(f.ai.changeSetting(f.staff.platform_owner!, body), denied(400, 'invalid_ai_change'));
    }
    for (const monthlyLimitUsd of [0, 21, 1000]) await assert.rejects(f.ai.changeSetting(f.staff.platform_owner!, { ...off, monthlyLimitUsd }), denied(400, 'ai_limit_out_of_range'));
    assert.equal((await f.directory.detail(f.owner.id, lunch.id, f.owner.actor)).longDescription.waiting, true);

    assert.deepEqual([(await f.ai.changeSetting(f.staff.application_operator!, off)).changed, (await f.ai.changeSetting(f.staff.application_operator!, off)).changed], [true, false], 'sent twice, saved once');
    assert.deepEqual(await tick(f.queue, never, 10, f.spending), { state: 'switched_off' });
    assert.equal((await f.directory.detail(f.owner.id, lunch.id, f.owner.actor)).longDescription.waiting, false, 'the owner is not told to expect a text');
    assert.equal((await f.ai.detail(f.staff.platform_owner!, {})).writer.state, 'switched_off');
    await assert.rejects(f.ai.changeSetting(f.staff.platform_admin!, { ...off, enabled: true }), denied(409, 'stale_ai_change'));
    const on = await f.ai.changeSetting(f.staff.platform_admin!, { enabled: true, monthlyLimitUsd: 5, reference: 'ai-on-001', expectedVersion: '1' });
    assert.deepEqual([on.setting.enabled, on.setting.monthlyLimitUsd, on.setting.version], [true, 5, '2']);
    assert.deepEqual((await f.pool.query("SELECT action,target_type,target_id,reference FROM operator_audit_events WHERE target_id='ai' ORDER BY occurred_at,action")).rows.map(row => Object.values(row).join(' ')),
      ['operator.ai.disabled platform_setting ai ai-off-001', 'operator.ai.enabled platform_setting ai ai-on-001', 'operator.ai.limit_changed platform_setting ai ai-on-001']);

    // A larger number already in the table still means the ceiling.
    await f.pool.query('UPDATE platform_ai_setting SET monthly_limit_usd=500');
    assert.equal((await aiSetting(f.pool)).monthlyLimitUsd, monthlyCeilingUsd);
  } finally { await f.close(); }
});

test('every request is counted, and work waits for the next month once the limit is near', live, async () => {
  const f = await fixture();
  try {
    const lunch = await f.listed('Lunch');
    assert.equal((await tick(f.queue, answering(lunch.site), 10, f.spending)).state, 'written');
    assert.deepEqual(await f.requests(), [{ state: 'answered', cost: 520_000 }, { state: 'answered', cost: 520_000 }]);
    assert.equal(await spentThisMonth(f.pool), 1_040_000);
    const seen = await f.ai.detail(f.staff.support_reader!, {});
    assert.deepEqual([seen.spending.monthMicros, seen.descriptions[0]!.costMicros, seen.descriptions[0]!.state, seen.descriptions[0]!.origin], [1_040_000, 1_040_000, 'written', 'ai']);

    await f.listed('Dinner');
    await f.ai.changeSetting(f.staff.platform_owner!, { enabled: true, monthlyLimitUsd: 2, reference: 'lower-001', expectedVersion: '0' });
    assert.deepEqual(await tick(f.queue, never, 10, f.spending), { state: 'month_limit' }, 'less than one reserved request is left');
    // The record is settled once and stays; only a new month makes room.
    await assert.rejects(f.pool.query('UPDATE ai_requests SET cost_micros=0'), /settled once/);
    await assert.rejects(f.pool.query('DELETE FROM ai_requests'), /settled once|permission denied/);
    await f.pool.query("INSERT INTO ai_requests(feature,cost_micros,started_at) VALUES('app_description',19000000,date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 second')");
    assert.equal(await spentThisMonth(f.pool), 1_040_000, 'last month does not count');
    await f.ai.changeSetting(f.staff.platform_owner!, { enabled: true, monthlyLimitUsd: 3, reference: 'raise-001', expectedVersion: '1' });
    assert.equal(await f.spending.blocked(), null);
  } finally { await f.close(); }
});

test('a failed request is free only when the provider did not charge for it', live, async () => {
  const f = await fixture(), job = async (id: string) => (await f.pool.query('SELECT status,attempts FROM application_description_jobs WHERE application_id=$1', [id])).rows[0];
  try {
    const lunch = await f.listed('Lunch');
    assert.deepEqual(await tick(f.queue, async () => { throw apiError(429); }, 10, f.spending), { state: 'failed', appId: lunch.id, reason: 'provider_rate_limit' });
    assert.deepEqual([await f.requests(), await job(lunch.id)], [[{ state: 'not_billed', cost: 0 }], { status: 'queued', attempts: 0 }]);
    assert.equal((await f.ai.detail(f.staff.support_reader!, {})).writer.problem, 'provider_rate_limit');
    await f.again(); await tick(f.queue, async () => { throw new Anthropic.APIConnectionTimeoutError(); }, 10, f.spending);
    assert.deepEqual([(await f.requests())[1], await job(lunch.id)], [{ state: 'unknown', cost: reserveMicros }, { status: 'queued', attempts: 1 }]);
    // A crash leaves the reserve counted.
    await f.pool.query("INSERT INTO ai_requests(feature,application_id,cost_micros) VALUES('app_description',$1,$2)", [lunch.id, reserveMicros]);
    assert.equal(await spentThisMonth(f.pool), 2 * reserveMicros);
    await f.again(); assert.equal((await tick(f.queue, answering(lunch.site), 10, f.spending)).state, 'written');
    assert.equal((await f.ai.detail(f.staff.support_reader!, {})).writer.problem, null, 'a later success clears the problem');
  } finally { await f.close(); }
});

test('nobody pays twice: the lease is renewed, and work stops when the owner writes first', live, async () => {
  const f = await fixture();
  try {
    const lunch = await f.listed('Lunch'), lease = (await f.queue.claim())!;
    await f.pool.query("UPDATE application_description_jobs SET lease_expires_at=now()+interval '1 second'");
    assert.equal(await f.queue.renew(lease), true);
    assert.equal((await f.pool.query("SELECT lease_expires_at>now()+interval '15 minutes' AS long FROM application_description_jobs")).rows[0].long, true);
    assert.equal(await f.queue.renew({ ...lease, lease: randomUUID() }), false);
    // It stopped in its last attempt: the text shows as failed instead of being written forever.
    await f.pool.query("UPDATE application_description_jobs SET attempts=3,lease_expires_at=now()");
    assert.equal(await f.queue.claim(), null);
    const failed = (await f.ai.detail(f.staff.support_reader!, { state: 'failed' })).descriptions;
    assert.deepEqual(failed.map(row => [row.applicationId, row.reason, row.attempts]), [[lunch.id, 'interrupted', 3]]);

    const retry = (reference: string, id = lunch.id) => f.ai.retry(f.staff.platform_admin!, id, { reference });
    await assert.rejects(retry('a b'), denied(400, 'invalid_description_retry'));
    await assert.rejects(retry('retry-001', randomUUID()), denied(404, 'description_not_found'));
    assert.deepEqual([(await retry('retry-001')).changed, (await retry('retry-001')).changed], [true, false]);
    assert.equal((await f.pool.query("SELECT 1 FROM operator_audit_events WHERE action='application.description_retried' AND target_id=$1", [lunch.id])).rowCount, 1);

    let asked = 0;
    const result = await tick(f.queue, async params => {
      asked++;
      await f.directory.changeLongDescription(f.owner.id, lunch.id, { action: 'save', text: 'The owner wrote this while the AI was still reading pages.', expectedVersion: '0' }, f.owner.actor);
      return answering(lunch.site)(params);
    }, 10, f.spending);
    assert.deepEqual([result, asked], [{ state: 'failed', appId: lunch.id, reason: 'not_needed' }, 1], 'the second request is never sent');
    await assert.rejects(retry('retry-002'), denied(409, 'description_not_failed'));
  } finally { await f.close(); }
});

test('the list is paged and filtered, and an old report means the writer is not running', live, async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 27; i++) await f.listed(`App ${i}`);
    const first = await f.ai.detail(f.staff.support_reader!, {}), second = await f.ai.detail(f.staff.support_reader!, { after: first.nextCursor });
    assert.deepEqual([first.descriptions.length, second.descriptions.length, second.nextCursor, first.counts.waiting], [25, 2, null, 27]);
    assert.equal(new Set([...first.descriptions, ...second.descriptions].map(row => row.applicationId)).size, 27);
    assert.deepEqual((await f.ai.detail(f.staff.support_reader!, { state: 'written' })).descriptions, []);
    assert.deepEqual([first.writer.state, first.writer.seenAt], ['not_running', null]);
    await tick(f.queue, null, 3, f.spending, 'key_not_usable');
    assert.deepEqual([(await f.ai.detail(f.staff.support_reader!, {})).writer].map(w => [w.state, w.dailyLimit, w.startedToday]), [['key_not_usable', 3, 0]]);
    await f.pool.query("UPDATE ai_writer_report SET seen_at=now()-interval '4 minutes'");
    assert.equal((await f.ai.detail(f.staff.support_reader!, {})).writer.state, 'not_running');
  } finally { await f.close(); }
});
