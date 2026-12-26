import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { POST } from '../app/speed/route';
import { pageSpeedContract, parseSpeedReport, parseVisit, speedPage, speedPages, speedText, speedVerdict } from '../lib/page-speed';

test('an address with an ID or a name is never the name of a page', () => {
  assert.equal(speedPage('/'), '/'); assert.equal(speedPage('/organizations/11111111-1111-4111-8111-111111111111'), '/organizations/:id');
  for (const path of ['/directory/lunch-finder', '/organizations/:id', '/organizations/11111111-1111-4111-8111-111111111111/leavers', '/people/ama', '/other']) assert.equal(speedPage(path), 'other');
  const api = readFileSync(new URL('../../api/src/page-speed.ts', import.meta.url), 'utf8');
  assert.deepEqual([.../speedPages = \[([^\]]+)\]/.exec(api)![1]!.matchAll(/'([^']+)'/g)].map(match => match[1]), [...speedPages], 'the API knows the same pages');
});

test('the route passes on the numbers and nothing about the visitor', async () => {
  const before = { api: process.env.API_INTERNAL_URL, fetch: globalThis.fetch }, sent: { url: string; init: RequestInit }[] = [];
  process.env.API_INTERNAL_URL = 'http://api.internal.example.test:3001';
  globalThis.fetch = (async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response(null, { status: 204 }); }) as unknown as typeof fetch;
  const post = (body: string, headers: Record<string, string> = {}) => POST(new Request('https://accesslobby.example.test/speed', { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', cookie: 'a=b', 'user-agent': 'Phone 9', ...headers } }));
  try {
    const visit = { page: '/', device: 'phone', load: 1200, shift: 0 };
    assert.equal((await post(JSON.stringify({ ...visit, person: 'ama' }))).status, 204);
    assert.deepEqual([sent[0]!.url, sent[0]!.init.headers, JSON.parse(sent[0]!.init.body as string)], ['http://api.internal.example.test:3001/v1/public/page-speed', { 'content-type': 'application/json' }, visit]);
    assert.equal((await post(JSON.stringify(visit), { 'sec-fetch-site': 'cross-site' })).status, 400);
    assert.equal((await post(JSON.stringify(visit), { 'content-type': 'text/plain' })).status, 400);
    for (const bad of ['', '{', '{}', JSON.stringify({ ...visit, load: -1 }), JSON.stringify({ ...visit, page: '/people/ama' }), JSON.stringify({ ...visit, more: 'x'.repeat(600) })]) assert.equal((await post(bad)).status, 400);
    assert.equal(sent.length, 1);
    globalThis.fetch = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
    assert.equal((await post(JSON.stringify(visit))).status, 204, 'a lost figure is not the visitor’s problem');
  } finally { globalThis.fetch = before.fetch; if (before.api === undefined) delete process.env.API_INTERNAL_URL; else process.env.API_INTERNAL_URL = before.api; }
  assert.equal(parseVisit({ page: '/', device: 'phone' }), null);
});

test('a figure is judged by the published limits, and not at all with too few visits', () => {
  const report = parseSpeedReport({ contract: pageSpeedContract, periodDays: 28, minimum: 50, pages: [{ page: '/', device: 'phone', load: { visits: 60, within: 3000 }, reply: null, shift: { visits: 60, within: null } }] })!;
  const row = report.pages[0]!;
  assert.deepEqual([speedVerdict('load', row.load), speedText('load', row.load)], ['Could be better', 'within 3 seconds']);
  assert.deepEqual([speedVerdict('reply', row.reply), speedText('reply', row.reply)], ['Too few visits', null]);
  assert.equal(speedVerdict('shift', row.shift), 'Poor'); assert.equal(speedVerdict('reply', { visits: 60, within: 200 }), 'Good');
  assert.equal(speedText('shift', { visits: 60, within: 50 }), 'up to 0.05');
  for (const bad of [null, {}, { contract: pageSpeedContract, periodDays: 28, minimum: 50, pages: [{ page: '/x', device: 'phone', load: null, reply: null, shift: null }] }]) assert.equal(parseSpeedReport(bad), null);
});
