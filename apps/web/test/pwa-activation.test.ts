import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { updateStep } from '../lib/pwa-update-policy';
import { serviceWorkerSource } from '../lib/pwa-worker';

const origin = 'https://accesslobby.example.test', build = 'c'.repeat(40);

function harness(skip: () => Promise<void> = async () => {}) {
  const handlers = new Map<string, (event: any) => void>();
  let activations = 0;
  vm.runInNewContext(serviceWorkerSource(build), {
    URL, setTimeout, clearTimeout,
    self: {
      location: new URL(origin),
      addEventListener: (type: string, handler: (event: any) => void) => handlers.set(type, handler),
      skipWaiting: () => { activations++; return skip(); },
      clients: { matchAll: () => { throw new Error('No other window may decide about an update'); } },
    },
  });
  return {
    activations: () => activations,
    async request(type: string, url = origin + '/account', withReply = true) {
      const replies: unknown[] = [];
      let done: Promise<unknown> | undefined;
      handlers.get('message')!({ data: { type, protocol: 2 }, source: { url },
        ports: withReply ? [{ postMessage: (reply: unknown) => replies.push(reply), close() {} }] : [],
        waitUntil: (promise: Promise<unknown>) => { done = promise; } });
      await done;
      return JSON.parse(JSON.stringify(replies)) as unknown[];
    },
  };
}

test('UPD-001: a page on any route may take the update, whatever other windows show', async () => {
  const h = harness();
  const accepted = [{ type: 'ACCESSLOBBY_ACTIVATION_RESULT', status: 'accepted' }];
  for (const path of ['/', '/account', '/organizations/id', '/admin/people', '/a-future-page']) {
    assert.deepEqual(await h.request('ACCESSLOBBY_ACTIVATE', origin + path), accepted, path);
  }
  assert.equal(h.activations(), 5);
  assert.deepEqual(await h.request('ACCESSLOBBY_ACTIVATE', origin, false), [], 'The first callers sent no reply port');
  assert.equal(h.activations(), 6);
});

test('another origin and unknown messages change nothing; a browser refusal is reported', async () => {
  const h = harness();
  assert.deepEqual(await h.request('ACCESSLOBBY_ACTIVATE', 'https://iam.example.test/'), []);
  assert.deepEqual(await h.request('ACCESSLOBBY_BUILD', 'https://iam.example.test/'), []);
  assert.deepEqual(await h.request('SOMETHING_ELSE'), []);
  assert.equal(h.activations(), 0);
  const refused = harness(async () => { throw new Error('refused'); });
  assert.deepEqual(await refused.request('ACCESSLOBBY_ACTIVATE'), [{ type: 'ACCESSLOBBY_ACTIVATION_RESULT', status: 'failed' }]);
});

test('a worker names its release without taking over', async () => {
  const h = harness();
  assert.deepEqual(await h.request('ACCESSLOBBY_BUILD'), [build]);
  assert.equal(h.activations(), 0);
});

test('only a page from another release offers an update', () => {
  assert.equal(updateStep(build, build, true), 'quiet', 'the page is new already: no message, no reload');
  assert.equal(updateStep(build, build, false), 'none');
  assert.equal(updateStep('a'.repeat(40), build, true), 'offer');
  assert.equal(updateStep('a'.repeat(40), build, false), 'offer', 'another window let the new worker take over');
  assert.equal(updateStep(build, undefined, true), 'offer', 'an older worker that waits, after going back a release');
  assert.equal(updateStep(build, undefined, false), 'none', 'the worker from before this change stays silent');
});
