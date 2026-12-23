import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ensureWorkerSecret, workerSecret } from '../src/worker-secret.js';

test('the worker secret is made once, kept across deploys, replaced when damaged and removed when switched off', t => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-secret-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'client-secret'), env = { ACTIVATION_WORKER_SECRET_FILE: path };
  assert.equal(workerSecret(env), undefined, 'no file means the worker is not set up');
  assert.equal(ensureWorkerSecret(path, undefined), 'created');
  const first = workerSecret(env);
  assert.match(first ?? '', /^[0-9a-f]{64}$/);
  assert.equal(ensureWorkerSecret(path, 'true'), 'kept');
  assert.equal(workerSecret(env), first);
  writeFileSync(path, 'short');
  assert.equal(ensureWorkerSecret(path, ''), 'created');
  assert.notEqual(workerSecret(env), first);
  assert.throws(() => ensureWorkerSecret(path, 'yes'), /invalid_worker_switch/);
  assert.equal(ensureWorkerSecret(path, 'false'), 'removed');
  assert.equal(workerSecret(env), undefined);
  assert.equal(workerSecret({ ...env, ACTIVATION_WORKER_CLIENT_SECRET: 'x'.repeat(40) }), 'x'.repeat(40));
});

test('two servers given the same worker secret both hold it, and a damaged one is refused', t => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-secret-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'client-secret'), env = { ACTIVATION_WORKER_SECRET_FILE: path }, shared = 'ab'.repeat(32);
  assert.equal(ensureWorkerSecret(path, undefined), 'created');
  assert.equal(ensureWorkerSecret(path, undefined, shared), 'created', 'the shared secret replaces one this server made');
  assert.equal(workerSecret(env), shared);
  assert.equal(ensureWorkerSecret(path, undefined, shared), 'kept');
  assert.throws(() => ensureWorkerSecret(path, undefined, 'short'), /invalid_worker_secret/);
  assert.equal(workerSecret(env), shared);
  assert.equal(ensureWorkerSecret(path, 'false', shared), 'removed');
});
