import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { safeUpdateBoundary } from '../lib/pwa-update-policy';

/** Execute the actual component's mount effects with browser API faults. The
 * React hooks only collect effects: the assertions concern worker registration,
 * local update detection and teardown, not a duplicate lifecycle implementation. */
function lifecycle(channelFault: 'constructor' | 'post' | 'none', waiting = false, registrationFailures = 0) {
  const effects: Array<() => void | (() => void)> = [];
  const states: unknown[] = [], listeners = new Set<string>();
  const callbacks = new Map<string, () => void>();
  let now = Date.UTC(2026, 11, 2, 12);
  let registrations = 0, updates = 0, closes = 0, intervals = 0;
  const checkErrors: unknown[] = [];
  let stateIndex = 0;
  const worker = { addEventListener() {}, state: 'installed' };
  const registration = { waiting: waiting ? worker : null, installing: null,
    addEventListener() {}, async update() { updates++; } };
  const serviceWorker = { controller: {},
    addEventListener(name: string) { listeners.add('worker:' + name); },
    removeEventListener(name: string) { listeners.delete('worker:' + name); },
    async register(path: string, options: unknown) {
      assert.equal(path, '/sw.js');
      assert.deepEqual(JSON.parse(JSON.stringify(options)), { scope: '/', updateViaCache: 'none' });
      registrations++;
      if (registrations <= registrationFailures) throw new TypeError('Synthetic worker registration network failure');
      return registration;
    },
  };
  class BroadcastChannel {
    onmessage: ((event: unknown) => void) | null = null;
    constructor(name: string) {
      assert.equal(name, 'accesslobby-pwa-update');
      if (channelFault === 'constructor') throw new DOMException('Synthetic channel storage denial', 'SecurityError');
    }
    postMessage() {
      if (channelFault === 'post') throw new DOMException('Synthetic channel unavailable', 'InvalidStateError');
    }
    close() { closes++; }
  }
  const document = { hidden: false,
    addEventListener(name: string) { listeners.add('document:' + name); },
    removeEventListener(name: string) { listeners.delete('document:' + name); },
  };
  const window = { BroadcastChannel, location: { pathname: '/', origin: 'https://account.example.test' },
    setInterval() { intervals++; return 1; }, clearInterval() { intervals--; },
    addEventListener(name: string, action: () => void) { listeners.add('window:' + name); callbacks.set(name, action); },
    removeEventListener(name: string) { listeners.delete('window:' + name); callbacks.delete(name); },
  };
  const source = readFileSync(new URL('../components/pwa-lifecycle.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports: { PwaLifecycle?: () => unknown } = {};
  vm.runInNewContext(compiled, { exports, document, window, BroadcastChannel, Date: { now: () => now },
    navigator: { serviceWorker }, process: { env: { NODE_ENV: 'production' } },
    require(name: string) {
      if (name === 'react') return {
        useEffect: (effect: () => void | (() => void)) => effects.push(effect),
        useRef: (current: unknown) => ({ current }),
        useState: (value: unknown) => {
          const index = stateIndex++;
          return [value, (next: unknown) => { states.push(next); if (index === 3) checkErrors.push(next); }];
        },
      };
      if (name === 'next/navigation') return { usePathname: () => '/' };
      if (name === '@/lib/pwa-update-policy') return { safeUpdateBoundary };
      if (name === 'react/jsx-runtime') return {};
      throw new Error('Unexpected fixture module ' + name);
    },
  });
  exports.PwaLifecycle!();
  const cleanups: Array<() => void> = [];
  return { states, listeners, checkErrors,
    mount() { for (const effect of effects) { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); } },
    unmount() { for (const cleanup of cleanups.reverse()) cleanup(); },
    observations: () => ({ registrations, updates, closes, intervals }),
    clock: () => now,
    setClock(value: number) { now = value; },
    focus() { callbacks.get('focus')?.(); },
    reconnect() { callbacks.get('online')?.(); },
  };
}

test('a failed initial worker registration retries on reconnection and clears its stale error', async () => {
  const component = lifecycle('none', false, 1);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    component.mount(); await settle();
    assert.equal(component.observations().registrations, 1);
    assert.equal(component.observations().updates, 0);
    assert.equal(component.checkErrors.at(-1), true);
    component.reconnect(); component.reconnect(); component.focus(); await settle();
    assert.equal(component.observations().registrations, 2, 'Reconnection retries the actual failed registration without a reload');
    assert.equal(component.observations().updates, 1);
    assert.equal(component.checkErrors.at(-1), false, 'A successful local check removes the obsolete failure message');
    component.focus(); await settle();
    assert.equal(component.observations().registrations, 2, 'Successful registration is reused');
    assert.equal(component.observations().updates, 1, 'Ordinary focus remains throttled after recovery');
  } finally { component.unmount(); }
  assert.equal(component.observations().intervals, 0);
  assert.equal(component.listeners.size, 0);
});

test('browser clock rollback cannot indefinitely suppress local update checks and ordinary throttling resumes', async () => {
  const component = lifecycle('none');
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

for (const fault of ['constructor', 'post', 'none'] as const) {
  test(`optional update channel ${fault} cannot prevent worker registration or lifecycle cleanup`, async () => {
    const component = lifecycle(fault, true);
    try {
      assert.doesNotThrow(() => component.mount());
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(component.observations().registrations, 1);
      assert.equal(component.observations().updates, 1, 'Local worker checks must remain independent of announcements');
      assert(component.states.includes(true), 'A waiting local worker remains detectable');
      assert(component.listeners.has('worker:controllerchange'));
      assert(component.listeners.has('worker:message'));
    } finally { component.unmount(); }
    assert.equal(component.observations().intervals, 0, 'Every mounted interval is cleaned up');
    assert.equal(component.listeners.size, 0, 'Lifecycle listeners must be removable after optional channel failure');
    assert.equal(component.observations().closes, fault === 'constructor' ? 0 : 1);
  });
}
