import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDirectoryVisibility } from '../lib/directory-visibility';
import { isPageView } from '../lib/page-view';

const totals = (browsed: number | null, found: number | null, opened: number | null) => ({ browsed: { value: browsed }, found: { value: found }, opened: { value: opened } });
const report = { periodDays: 28, minimum: 5, since: '2026-12-24', current: totals(120, null, 0), previous: totals(5, 0, null) };

test('directory totals keep hidden, none and not counted apart', () => {
  const parsed = parseDirectoryVisibility(report)!;
  assert.deepEqual([parsed.current, parsed.previous], [{ browsed: 120, found: null, opened: 0 }, { browsed: 5, found: 0, opened: null }]);
  assert.equal(parseDirectoryVisibility({ ...report, previous: null })!.previous, null);
  assert.equal(parseDirectoryVisibility({ ...report, since: null })!.since, null);
  for (const bad of [null, { ...report, minimum: 1 }, { ...report, periodDays: 0 }, { ...report, since: 'today' }, { ...report, current: totals(3, 0, 0) }, { ...report, current: totals(-1, 0, 0) },
    { ...report, current: undefined }, { ...report, previous: undefined }, { ...report, previous: { browsed: { value: 5 } } }]) assert.equal(parseDirectoryVisibility(bad), null, JSON.stringify(bad));
});

test('only a page that a person opened is counted', () => {
  const view = (agent: string | null, more: Record<string, string> = {}) => isPageView(new Headers({ ...(agent ? { 'user-agent': agent } : {}), ...more }));
  const phone = (model: string) => `Mozilla/5.0 (Linux; Android 14; ${model}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36`;
  assert(view(phone('TECNO KJ5'))); assert(view(phone('CUBOT X50')));
  assert(view('Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1'));
  for (const name of [null, 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'facebookexternalhit/1.1', 'WhatsApp/2.24',
    'curl/8.5.0', 'python-requests/2.32', 'node', 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/143.0.0.0 Safari/537.36']) assert(!view(name), String(name));
  assert(!view(phone('TECNO KJ5'), { 'sec-purpose': 'prefetch;prerender' })); assert(!view(phone('TECNO KJ5'), { purpose: 'prefetch' }));
});
