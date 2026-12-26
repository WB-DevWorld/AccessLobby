import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { proxy, sharedPageSeconds } from '../proxy';
import { siteDescription } from '../components/structured-data';

process.env.WEB_BASE_URL ??= 'https://accesslobby.example.test';

const shared = async (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  (await proxy(new NextRequest(`https://accesslobby.example.test${path}`, { headers, method }))).headers.get('cloudflare-cdn-cache-control');

test('PERF-001: only a plain visit to a page that is the same for everybody may be kept near the visitor', async () => {
  for (const path of ['/', '/business', '/trust', '/developers/api']) assert.equal(await shared(path), `max-age=${sharedPageSeconds}`, path);
  for (const [path, headers, method] of [['/', { cookie: 'x=1' }], ['/?error=x', {}], ['/directory', {}], ['/account', {}], ['/auth/login', {}], ['/recovery', {}],
    ['/', { rsc: '1' }], ['/', { authorization: 'Bearer x' }], ['/', {}, 'POST']] as [string, Record<string, string>, string?][]) {
    assert.equal(await shared(path, headers, method), null, `${method ?? 'GET'} ${path} ${JSON.stringify(headers)}`);
  }
});

test('the description for search engines names the site, the company and nothing private', () => {
  const text = JSON.stringify(siteDescription(new URL('https://accesslobby.example.test')));
  assert(text.includes('BPA CETECH GLOBAL LTD') && text.includes('"https://accesslobby.example.test/#company"'));
  assert(!/@example|price|aggregateRating|review/i.test(text));
});
