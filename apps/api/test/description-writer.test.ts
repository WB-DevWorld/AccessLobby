import assert from 'node:assert/strict';
import test from 'node:test';
import { DescriptionError, groundedSentences, plainSentence, writeDescription, type Ask } from '../src/description-writer.js';
import { parseDailyLimit, providerKey } from '../src/description-service.js';

const subject = { name: 'Lunch finder', description: 'Order lunch from places near you.', website: 'https://lunch.example.org/' };
const site = { url: 'https://lunch.example.org/about', title: 'About Lunch finder',
  text: 'Lunch finder shows kitchens within two kilometres of you.\nYou choose a dish and pick a delivery time.  The kitchen confirms “every order” itself.' };
const review = { url: 'https://news.example.net/lunch', title: 'Lunch apps', text: 'Lunch finder (lunch.example.org) works in three cities and takes orders until noon.' };
const other = { url: 'https://other.example.net/', title: 'Another Lunch finder', text: 'Lunch finder is a board game for two to four players about sandwiches.' };
const s = (text: string, url: string, quote: string) => ({ text, url, quote });
const good = [
  s('Lunch finder shows kitchens within two kilometres.', site.url, 'shows kitchens within two kilometres of you'),
  s('People choose a dish and a delivery time.', site.url, 'You choose a dish and pick a delivery time.'),
  s('Each kitchen confirms its orders.', site.url, 'the kitchen confirms "every order" itself'),
  s('It takes orders until noon.', review.url, 'takes orders until noon'),
];
const fetched = (pages: Array<typeof site>) => pages.map(page => ({ type: 'web_fetch_tool_result', tool_use_id: 'x', content: { type: 'web_fetch_result', url: page.url,
  retrieved_at: null, content: { type: 'document', title: page.title, citations: null, source: { type: 'text', media_type: 'text/plain', data: page.text } } } }));
const reply = (value: unknown, before: unknown[] = [], stop_reason = 'end_turn') => ({ model: 'served-model', stop_reason,
  content: [...before, { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
  usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: null, cache_read_input_tokens: 1, server_tool_use: { web_search_requests: 1 } } });
const asks = (...replies: unknown[]) => {
  const sent: any[] = [];
  const ask = (async params => { sent.push(structuredClone(params)); return replies[sent.length - 1]; }) as Ask;
  return { ask, sent };
};
const verdicts = (...supported: boolean[]) => ({ results: supported.map((value, index) => ({ number: index + 1, supported: value })) });
const code = (expected: string, retry: boolean) => (error: unknown) => error instanceof DescriptionError && error.code === expected && error.retry === retry;

test('only sentences quoted from a fetched page about this app are kept', () => {
  const kept = (sentences: unknown[]) => groundedSentences({ paragraphs: [{ sentences }] }, subject, [site, review, other]).flat().map(item => item.text);
  assert.deepEqual(kept(good), good.map(item => item.text));
  assert.deepEqual(kept([s('People order lunch near them.', 'owner', 'Order lunch from places')]), ['People order lunch near them.']);
  for (const [why, bad] of Object.entries({
    'words that are not on the page': s('It works in forty countries.', site.url, 'available in forty countries worldwide'),
    'a page that was not fetched': s('It works in three cities.', 'https://made-up.example.net/', 'works in three cities and takes orders'),
    'another product with the same name': s('It is a board game for players.', other.url, 'is a board game for two to four players'),
    'a quote too short to show anything': s('It works in three cities.', review.url, 'three cities'),
    'a web address': s('Order at lunch.example.com today.', site.url, 'You choose a dish and pick a delivery time.'),
    'markup': s('<b>People</b> choose a dish.', site.url, 'You choose a dish and pick a delivery time.'),
    'wrong types': { text: 1, url: site.url, quote: null },
  })) assert.deepEqual(kept([bad]), [], why);
  assert.throws(() => groundedSentences({ text: 'free text' }, subject, [site]), code('invalid_answer', true));
});

test('a sentence cannot carry contact details, money or hidden characters', () => {
  assert.equal(plainSentence('People choose a dish and a delivery time.'), true);
  for (const bad of ['Write to help@lunch.example for more.', 'Call +233 20 123 4567 to order.', 'It costs $5 a month to use.', 'See www.lunch for the menu.',
    'Text with a \u202e trick inside it.', 'Zero\u200bwidth characters hide here.', 'No full stop at the end', 'Short.', 'x'.repeat(400) + '.']) {
    assert.equal(plainSentence(bad), false, bad);
  }
});

test('the published text is what a second check confirmed, with its sources and evidence', async () => {
  const { ask, sent } = asks(reply({ paragraphs: [{ sentences: good.slice(0, 2) }, { sentences: good.slice(2) }] }, fetched([site, review, other])), reply(verdicts(true, true, false, true)));
  const { written, usage } = await writeDescription(subject, ask);
  assert.equal(written.body, `${good[0]!.text} ${good[1]!.text}\n\n${good[3]!.text}`);
  assert.deepEqual(written.sources, [{ url: site.url, title: site.title }, { url: review.url, title: review.title }]);
  assert.deepEqual(written.evidence, [good[0], good[1], good[3]]);
  assert.equal(written.model, 'served-model');
  assert.deepEqual(usage, { inputTokens: 22, outputTokens: 10, searches: 2 });
  // The second request sees quotes only: no pages, no tools, no first answer.
  assert.equal(sent.length, 2);
  assert.equal(sent[1].tools, undefined);
  assert.equal(JSON.stringify(sent[1]).includes('board game'), false);
  assert.equal(sent[1].messages.length, 1);
});

test('a long search is resumed, and pages from every part count', async () => {
  const first = { ...reply('', fetched([site]), 'pause_turn') }, { ask, sent } = asks(first, reply({ paragraphs: [{ sentences: good }] }, fetched([review])), reply(verdicts(true, true, true, true)));
  assert.equal((await writeDescription(subject, ask)).written.sources.length, 2);
  assert.deepEqual(sent[1].messages[1], { role: 'assistant', content: first.content });
});

test('nothing is published from a refusal, a cut-off answer or too little evidence', async () => {
  const pages = fetched([site, review]), draft = reply({ paragraphs: [{ sentences: good }] }, pages);
  const run = (...replies: unknown[]) => writeDescription(subject, asks(...replies).ask);
  await assert.rejects(run(reply('', [], 'refusal')), code('refused', false));
  for (const stop of ['max_tokens', 'schema_enforcement_failed', 'tool_use']) await assert.rejects(run(reply({ paragraphs: [{ sentences: good }] }, pages, stop)), code('unfinished', true));
  await assert.rejects(run(...Array(3).fill(reply('', [], 'pause_turn'))), code('unfinished', true));
  await assert.rejects(run(reply('Sure! Here is the text.', pages)), code('invalid_answer', true));
  await assert.rejects(run(reply({ paragraphs: [{ sentences: good }] })), code('not_enough_sources', false), 'no page was fetched');
  await assert.rejects(run(draft, reply(verdicts(true, true, false, false))), code('not_enough_sources', false));
  await assert.rejects(run(draft, reply({ results: [] })), code('not_enough_sources', false), 'silence is not a yes');
  await assert.rejects(run(draft, reply({ results: [1, 1, 2, 2, 3, 3].map(number => ({ number, supported: true })) })), code('not_enough_sources', false), 'two verdicts on one sentence are a no');
});

test('the writer starts only with a usable key and a bounded daily limit', () => {
  assert.equal(providerKey({}), null);
  assert.equal(providerKey({ ANTHROPIC_API_KEY_FILE: '/nonexistent/key' }), null);
  assert.equal(providerKey({ ANTHROPIC_API_KEY: 'test-only-key-0123456789' }), 'test-only-key-0123456789');
  assert.throws(() => providerKey({ ANTHROPIC_API_KEY: 'short' }), error => error instanceof Error && !error.message.includes('short'));
  assert.deepEqual([parseDailyLimit(undefined), parseDailyLimit('0'), parseDailyLimit('500')], [3, 0, 500]);
  for (const bad of ['501', '-1', '1.5', 'x']) assert.throws(() => parseDailyLimit(bad));
});
