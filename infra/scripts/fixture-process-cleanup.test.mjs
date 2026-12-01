import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { cleanupFixtureResources, stopOwnedFixtureProcess } from './fixture-process-cleanup.mjs';

test('actual failed spawn is reported as unstarted and removes cleanup listeners', async () => {
  const child = spawn('/nonexistent-owned-fixture-' + randomUUID(), [], { stdio: 'ignore' });
  await assert.rejects(stopOwnedFixtureProcess(child, { gracefulMs: 100, killedMs: 100 }),
    error => error.code === 'fixture_process_spawn_failed');
  assert.equal(child.pid, undefined);
  assert.equal(child.listenerCount('exit'), 0); assert.equal(child.listenerCount('error'), 0);
});

test('real SIGTERM-resistant owned child exits by SIGKILL before cleanup confirms success', async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000)"],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    await once(child, 'message', { signal: AbortSignal.timeout(3000) });
    const started = performance.now();
    const result = await stopOwnedFixtureProcess(child, { gracefulMs: 40, killedMs: 1000 });
    assert.deepEqual(result, { exitConfirmed: true, escalated: true });
    assert.equal(child.signalCode, 'SIGKILL'); assert(performance.now() - started < 2000);
    assert.equal(child.listenerCount('exit'), 0); assert.equal(child.listenerCount('error'), 0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(1000) }); child.kill('SIGKILL'); await exited;
    }
    if (child.connected) child.disconnect();
  }
});

test('a previously failed spawn stays a failure and existing caller listeners remain installed', async () => {
  const child = spawn('/nonexistent-owned-fixture-' + randomUUID(), [], { stdio: 'ignore' });
  const onError = () => {}; child.on('error', onError);
  await new Promise((resolve, reject) => {
    const onClose = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { child.off('close', onClose); reject(new Error('Failed spawn did not close')); }, 1000);
    child.once('close', onClose);
  });
  await assert.rejects(stopOwnedFixtureProcess(child, { gracefulMs: 15, killedMs: 15 }),
    error => error.code === 'fixture_process_spawn_failed');
  assert.equal(child.listenerCount('exit'), 0); assert.deepEqual(child.listeners('error'), [onError]);
  child.off('error', onError);
});

test('kill(false), signal errors and absent exit events fail within both bounds and detach listeners', async () => {
  for (const behavior of ['false', 'throw', 'true-without-exit']) {
    const child = Object.assign(new EventEmitter(), { pid: 123, exitCode: null, signalCode: null }), signals = [];
    child.kill = signal => { signals.push(signal); if (behavior === 'throw') throw new Error('private fixture diagnostic'); return behavior !== 'false'; };
    const started = performance.now();
    await assert.rejects(stopOwnedFixtureProcess(child, { gracefulMs: 15, killedMs: 15 }),
      error => error.code === 'fixture_process_exit_unconfirmed');
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']); assert(performance.now() - started < 1000);
    assert.equal(child.listenerCount('exit'), 0); assert.equal(child.listenerCount('error'), 0);
  }
});

test('unconfirmed child cleanup preserves failure and still attempts every remaining owned resource', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 123, exitCode: null, signalCode: null, kill: () => false }), attempted = [];
  const failures = await cleanupFixtureResources([
    { name: 'owned child', run: () => stopOwnedFixtureProcess(child, { gracefulMs: 10, killedMs: 10 }) },
    { name: 'other child', run: async () => { attempted.push('other child'); } },
    { name: 'issuer', run: async () => { attempted.push('issuer'); throw new Error('private fixture diagnostic'); } },
    { name: 'schema pool', run: async () => { attempted.push('schema pool'); } },
    { name: 'isolated schema', run: async () => { attempted.push('isolated schema'); } },
    { name: 'admin pool', run: async () => { attempted.push('admin pool'); } },
  ]);
  assert.deepEqual(attempted, ['other child', 'issuer', 'schema pool', 'isolated schema', 'admin pool']);
  assert.deepEqual(failures, [
    { name: 'owned child', code: 'fixture_process_exit_unconfirmed' }, { name: 'issuer', code: 'fixture_cleanup_failed' },
  ]);
  assert(!JSON.stringify(failures).includes('private fixture diagnostic'));
});
