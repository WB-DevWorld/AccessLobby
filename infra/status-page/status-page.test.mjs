import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createPage, data, lasted } from './page.mjs';
import { start } from './server.mjs';
import { services } from './services.mjs';
import { group, prometheus, readChecks, readHistory, view } from './status.mjs';

const tokens = JSON.parse(readFileSync(new URL('../../design/tokens.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-24T21:00:00Z'), SECOND = 1000, MINUTE = 60 * SECOND, DAY = 86_400_000;
const address = id => services.find(service => service.id === id).address;
/** Values from oldest to newest, 30 seconds apart; the newest is ten seconds old. */
const series = (id, values, newest = 10) => ({ metric: { instance: `${address(id)}/some/path` }, values: values.map((value, index) => [NOW / 1000 - newest - 30 * (values.length - 1 - index), String(value)]) });
const up = () => services.map(service => series(service.id, [1, 1, 1, 1, 1]));

/** Answers by the shape of the query, like the real thing. How a real one was tried: docs/runbooks/status-page.md. */
function fake({ probes = up(), errors = [], failing = [], oldest = 7 * DAY, missing = 0 } = {}) {
  const live = services.filter(service => service.environment === 'live');
  const each = value => live.map(service => ({ metric: { instance: address(service.id) }, value: [NOW / 1000, String(value)] }));
  return {
    instant: async query => query.startsWith('probe_failed') ? errors : query.startsWith('min_over') ? each((NOW - oldest) / 1000)
      : query.startsWith('count_over') ? each((oldest - missing) / 30_000) : probes,
    range: async (query, start, end) => failing.map(entry => ({ ...entry, values: entry.values.filter(([at]) => at * 1000 >= start && at * 1000 <= end) })).filter(entry => entry.values.length),
  };
}
const replace = (id, values, newest) => up().map(entry => entry.metric.instance.startsWith(`${address(id)}/`) ? series(id, values, newest) : entry);
const look = async (options, now = NOW) => view(services, await readChecks(fake(options), services, NOW), await readHistory(fake(options), services, NOW), now);
const stateOf = (status, id) => status.services.find(service => service.id === id).state;
const failures = (id, minutesAgo, checks) => ({ metric: { instance: address(id) }, values: Array.from({ length: checks }, (_, index) => [NOW / 1000 - minutesAgo * 60 + index * 30, '0']) });

test('everything answers', async () => {
  const status = await look();
  assert.equal(status.overall, 'working');
  assert.match(createPage(tokens).render(status), /<h1 id="headline">AccessLobby is working<\/h1>[^]*We saw no interruption in the last 7 days\./);
});

test('one failed check is not yet called an outage; two minutes of them is', async () => {
  const once = await look({ probes: replace('sign-in', [1, 1, 1, 1, 0]) });
  assert.equal(stateOf(once, 'sign-in'), 'checking');
  assert.equal(once.overall, 'checking');
  const down = await look({ probes: replace('sign-in', [1, 0, 0, 0, 0, 0]) });
  assert.equal(stateOf(down, 'sign-in'), 'not_working');
  assert.match(createPage(tokens).render(down), /<h1 id="headline">Sign-in is not working<\/h1>/);
});

test('a long outage says when it began, or nothing when the record cannot say', async () => {
  const probes = replace('app-connections', Array(10).fill(0));
  const known = await look({ probes, failing: [failures('app-connections', 180, 360)] });
  assert.equal(known.services.find(service => service.id === 'app-connections').since, NOW - 180 * MINUTE);
  assert.match(createPage(tokens).render(known), /not over yet/);
  const unknown = await look({ probes });
  assert.deepEqual(unknown.services.find(service => service.id === 'app-connections'), { id: 'app-connections', environment: 'live', name: 'Connections for apps', about: services[2].about, state: 'not_working' });
});

test('no answer from the monitoring never reads as working', async () => {
  assert.equal(view(services, null, null, NOW).overall, 'unknown');
  const stale = await look({}, NOW + 3 * MINUTE);
  assert.ok(stale.services.every(service => service.state === 'unknown'));
  const page = createPage(tokens).render(view(services, null, null, NOW));
  assert.match(page, /We cannot tell whether AccessLobby is working[^]*Not checked yet\.[^]*cannot be read right now/);
  assert.doesNotMatch(page, /We saw no interruption|<span>Working</);
  const partial = await look({ probes: up().slice(1) });
  assert.equal(partial.overall, 'unknown');
  assert.match(createPage(tokens).render(partial), /We cannot check all of AccessLobby/);
});

test('trouble on the test version does not change the headline', async () => {
  const status = await look({ probes: replace('test-sign-in', Array(10).fill(0)) });
  assert.equal(stateOf(status, 'test-sign-in'), 'not_working');
  assert.equal(status.overall, 'working');
});

test('too many server errors are told apart from an outage', async () => {
  const status = await look({ errors: [series('app-connections', [0, 1])] });
  assert.equal(stateOf(status, 'app-connections'), 'errors');
  assert.equal(status.overall, 'errors');
  assert.equal((await look({ errors: [series('app-connections', [1, 0])] })).overall, 'working');
});

test('other products in the same monitoring stay out', async () => {
  const other = { metric: { instance: 'https://other-product.example.test/health' }, values: [[NOW / 1000, '0']] };
  const lookalike = { metric: { instance: 'https://accounts.accesslobby.com.example.test/' }, values: [[NOW / 1000, '0']] };
  const status = await look({ probes: [other, lookalike, ...up()] });
  assert.equal(status.overall, 'working');
  assert.equal(status.services.length, 6);
});

test('failures at the same time are one interruption; a single failed check is none', () => {
  const at = minutes => ({ at: NOW - minutes * MINUTE, ok: false });
  const live = services.filter(service => service.environment === 'live');
  const events = group(live, new Map([
    ['sign-in', [at(60), at(59.5), at(59), at(20)]],
    ['app-connections', [at(59.5), at(59)]],
    ['account-pages', [at(300), at(299.5)]],
  ]));
  assert.deepEqual(events, [
    { start: NOW - 60 * MINUTE, end: NOW - 58.5 * MINUTE, services: ['sign-in', 'app-connections'] },
    { start: NOW - 300 * MINUTE, end: NOW - 299 * MINUTE, services: ['account-pages'] },
  ]);
});

test('the record says when it starts and what it missed', async () => {
  const page = createPage(tokens).render(await look({ oldest: 2 * DAY, missing: 45 * MINUTE }));
  assert.match(page, /We saw no interruption in the time since <time datetime="2026-12-22T21:00:00\.000Z" data-long>/);
  assert.match(page, /missing for about 45 minutes/);
  assert.deepEqual([lasted(70_000), lasted(120_000), lasted(3_600_000), lasted(5_460_000)], ['about 1 minute', 'about 2 minutes', 'about 1 hour', 'about 1 hour 31 minutes']);
});

test('neither the page nor the data names an address, and the notice is only text', async () => {
  const status = await look({ probes: replace('sign-in', [0, 0]), failing: [failures('sign-in', 30, 4)] });
  const page = createPage(tokens, 'Work on <b>Friday</b>').render(status);
  const words = `${page.replace('https://app.accesslobby.com/help#support', '')}${JSON.stringify(data(status))}`;
  assert.doesNotMatch(words, /accesslobby\.com|prometheus|blackbox|probe|keycloak|dokploy|some\/path/i);
  assert.match(page, /Work on &#60;b&#62;Friday/);
});

test('refuses what Prometheus reports as an error', async () => {
  const client = prometheus('http://monitor.test', async () => new Response(JSON.stringify({ status: 'error' }), { status: 422 }));
  await assert.rejects(client.instant('up', NOW), /Prometheus answered 422/);
});

test('serves the last result, and says so when the monitoring goes away', async context => {
  const log = context.mock.method(console, 'error', () => {});
  let now = NOW, broken = false, asked = 0;
  const healthy = fake();
  const client = { instant: async (...query) => { asked += 1; if (broken) throw new Error('gone'); return healthy.instant(...query); }, range: healthy.range };
  const { server, ready, refresh } = start({ client, tokens, notice: '', port: 0, now: () => now, every: 3_600_000 });
  context.after(() => { server.close(); server.closeAllConnections(); });
  await ready;
  const at = path => `http://127.0.0.1:${server.address().port}${path}`;
  const before = asked;
  const page = await fetch(at('/'));
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(await page.text(), /AccessLobby is working/);
  const answer = await fetch(at('/status.json?x=1'));
  assert.equal(answer.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual((await answer.json()).services[0], { id: 'sign-in', environment: 'live', name: 'Sign-in', status: 'working', since: null });
  assert.equal(asked, before, 'a visit must not reach the monitoring');
  assert.equal((await fetch(at('/'), { method: 'POST', body: 'x' })).status, 405);
  assert.equal((await fetch(at('/api/v1/query'))).status, 404);
  broken = true; now += 3 * MINUTE;
  await refresh(); await refresh();
  assert.equal(log.mock.callCount(), 1);
  assert.equal((await (await fetch(at('/status.json'))).json()).status, 'unknown');
  assert.equal((await fetch(at('/healthz'))).status, 200);
});
