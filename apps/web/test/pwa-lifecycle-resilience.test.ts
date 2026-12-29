import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as policy from '../lib/pwa-update-policy';

/** Execute the actual component's mount effects with browser API faults. The
 * React hooks only collect effects: the assertions concern worker registration,
 * local update detection and teardown, not a duplicate lifecycle implementation. */
const page = 'a'.repeat(40), next = 'b'.repeat(40);
function lifecycle({ waiting = null as string | null, active = page as string | null, registrationFailures = 0 } = {}) {
  const effects: Array<() => void | (() => void)> = [];
  const states: unknown[] = [], listeners = new Set<string>();
  const callbacks = new Map<string, () => void>();
  let now = Date.UTC(2026, 11, 2, 12);
  let registrations = 0, updates = 0, intervals = 0;
  const offers: unknown[] = [], asked: string[] = [];
  let stateIndex = 0;
  // `undefined` in place of a release stands for a worker that never answers.
  const worker = (build: string | undefined) => ({ postMessage(message: { type: string }, [port]: [{ postMessage(value: unknown): void }]) {
    asked.push(message.type);
    if (build) port.postMessage(message.type === 'ACCESSLOBBY_BUILD' ? build : { status: 'accepted' });
  } });
  class MessageChannel {
    port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close() {} };
    port2 = { postMessage: (data: unknown) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
  }
  const registration = { waiting: waiting ? worker(waiting) : null, active: worker(active ?? undefined), installing: null,
    addEventListener() {}, async update() { updates++; } };
  const serviceWorker = { controller: {},
    addEventListener(name: string, action: () => void) { listeners.add('worker:' + name); callbacks.set(name, action); },
    removeEventListener(name: string) { listeners.delete('worker:' + name); },
    async register(path: string, options: unknown) {
      assert.equal(path, '/sw.js');
      assert.deepEqual(JSON.parse(JSON.stringify(options)), { scope: '/', updateViaCache: 'none' });
      registrations++;
      if (registrations <= registrationFailures) throw new TypeError('Synthetic worker registration network failure');
      return registration;
    },
  };
  const document = { hidden: false,
    addEventListener(name: string) { listeners.add('document:' + name); },
    removeEventListener(name: string) { listeners.delete('document:' + name); },
  };
  const window = { setTimeout: (action: () => void) => { queueMicrotask(() => queueMicrotask(() => queueMicrotask(action))); return 1; }, clearTimeout() {},
    setInterval() { intervals++; return 1; }, clearInterval() { intervals--; },
    addEventListener(name: string, action: () => void) { listeners.add('window:' + name); callbacks.set(name, action); },
    removeEventListener(name: string) { listeners.delete('window:' + name); callbacks.delete(name); },
  };
  const source = readFileSync(new URL('../components/pwa-lifecycle.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports: { PwaLifecycle?: (props: { build: string }) => unknown } = {};
  vm.runInNewContext(compiled, { exports, document, window, MessageChannel, Date: { now: () => now },
    navigator: { serviceWorker }, process: { env: { NODE_ENV: 'production' } },
    require(name: string) {
      if (name === 'react') return {
        useEffect: (effect: () => void | (() => void)) => effects.push(effect),
        useRef: (current: unknown) => ({ current }),
        useState: (value: unknown) => {
          const index = stateIndex++;
          return [value, (next: unknown) => { states.push(next); if (index === 0) offers.push(next); }];
        },
      };
      if (name === '@/lib/pwa-update-policy') return policy;
      if (name === 'react/jsx-runtime') return {};
      throw new Error('Unexpected fixture module ' + name);
    },
  });
  exports.PwaLifecycle!({ build: page });
  const cleanups: Array<() => void> = [];
  return { states, listeners, offers, asked,
    mount() { for (const effect of effects) { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); } },
    unmount() { for (const cleanup of cleanups.reverse()) cleanup(); },
    observations: () => ({ registrations, updates, intervals }),
    clock: () => now,
    setClock(value: number) { now = value; },
    focus() { callbacks.get('focus')?.(); },
    takeover() { registration.waiting = null; registration.active = worker(next); callbacks.get('controllerchange')?.(); },
    reconnect() { callbacks.get('online')?.(); },
  };
}

test('a failed initial worker registration retries on reconnection', async () => {
  const component = lifecycle({ registrationFailures: 1 });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    component.mount(); await settle();
    assert.equal(component.observations().registrations, 1);
    assert.equal(component.observations().updates, 0);
    component.reconnect(); component.reconnect(); component.focus(); await settle();
    assert.equal(component.observations().registrations, 2, 'Reconnection retries the actual failed registration without a reload');
    assert.equal(component.observations().updates, 1);
    component.focus(); await settle();
    assert.equal(component.observations().registrations, 2, 'Successful registration is reused');
    assert.equal(component.observations().updates, 1, 'Ordinary focus remains throttled after recovery');
  } finally { component.unmount(); }
  assert.equal(component.observations().intervals, 0);
  assert.equal(component.listeners.size, 0);
});

test('browser clock rollback cannot indefinitely suppress local update checks and ordinary throttling resumes', async () => {
  const component = lifecycle();
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    component.mount(); await settle();
    assert.equal(component.observations().updates, 1);
    const initial = component.clock();
    component.setClock(initial + 10000); component.focus(); await settle();
    assert.equal(component.observations().updates, 1, 'A normal early focus stays throttled');
    component.setClock(initial - 60000); component.focus(); await settle();
    assert.equal(component.observations().updates, 2, 'A backward wall clock permits one fresh local worker check');
    component.setClock(initial - 1000); component.focus(); await settle();
    assert.equal(component.observations().updates, 2, 'Ordinary throttling resumes from the new observation');
    component.setClock(initial); component.focus(); await settle();
    assert.equal(component.observations().updates, 3, 'The exact sixty-second boundary permits the next check');
  } finally { component.unmount(); }
  assert.equal(component.observations().intervals, 0);
  assert.equal(component.listeners.size, 0);
});

const cases = [
  { name: 'a waiting newer release is offered', options: { waiting: next }, offer: true, asked: ['ACCESSLOBBY_BUILD'] },
  { name: 'a page that already is the waiting release lets it take over without a message', options: { waiting: page }, offer: false,
    asked: ['ACCESSLOBBY_BUILD', 'ACCESSLOBBY_ACTIVATE'] },
  { name: 'nothing is offered when page and worker match', options: {}, offer: false, asked: ['ACCESSLOBBY_BUILD'] },
  { name: 'a page left behind by another window is offered the update', options: { active: next }, offer: true, asked: ['ACCESSLOBBY_BUILD'] },
  { name: 'a worker from before UPD-001 cannot answer and nothing is offered', options: { active: null }, offer: false, asked: ['ACCESSLOBBY_BUILD'] },
];
for (const example of cases) {
  test(`UPD-001: ${example.name}`, async () => {
    const component = lifecycle(example.options);
    component.mount(); await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(component.offers.at(-1), example.offer);
    assert.deepEqual(component.asked, example.asked);
    component.unmount();
    assert.equal(component.observations().intervals, 0); assert.equal(component.listeners.size, 0);
  });
}

test('UPD-001: a window that stays open is offered the update after another window took it', async () => {
  const component = lifecycle();
  component.mount(); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(component.offers.at(-1), false);
  component.takeover(); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(component.offers.at(-1), true);
  component.unmount();
});
