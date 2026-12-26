import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { openIsolatedDatabase, testRuntimeRole } from './isolated-database.js';

/** The real API process, a local signing issuer and an isolated schema: REC-001 over HTTP. */
test('recovery over HTTP: a signed-in key, a signed-out request, the warning, and the stop', async () => {
  const db = await openIsolatedDatabase();
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' };
  let issuer = '';
  const iam = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/certs' ? { keys: [jwk] } : { issuer, jwks_uri: `${issuer}/certs` }));
  });
  iam.listen(0, '127.0.0.1'); await once(iam, 'listening');
  issuer = `http://127.0.0.1:${(iam.address() as AddressInfo).port}`;
  // Ask the system for a free port, then give it to the API.
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = (probe.address() as AddressInfo).port; probe.close(); await once(probe, 'close');
  const schema = (await db.pool.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema;
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set('options', `-c search_path=${schema}${testRuntimeRole ? ` -c role=${testRuntimeRole}` : ''}`);
  const api = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, DATABASE_URL: url.href, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'fixture-api', ALLOWED_CLIENT_IDS: 'accesslobby-web,other-app', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const stream of [api.stdout, api.stderr]) stream.on('data', chunk => { log += chunk; });
  const base = `http://127.0.0.1:${port}`, now = Math.floor(Date.now() / 1000);
  const token = (client: string, authTime = now) => new SignJWT({ azp: client, sid: crypto.randomUUID(), auth_time: authTime, typ: 'Bearer' })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setIssuer(issuer).setAudience('fixture-api').setSubject('lost-email').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const call = async (path: string, bearer?: string, body?: object) => {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) } });
    return { status: response.status, cache: response.headers.get('cache-control') ?? '', body: await response.json() as any };
  };
  try {
    for (let attempt = 0; ; attempt++) {
      if (api.exitCode !== null || attempt > 200) assert.fail(`API did not start: ${log.slice(-800)}`);
      try { if ((await fetch(`${base}/health/live`)).ok) break; } catch { /* still starting */ }
      await delay(100);
    }
    const web = await token('accesslobby-web'), other = await token('other-app');
    assert.equal((await call('/v1/account/recovery')).status, 401);
    assert.equal((await call('/v1/account/recovery', other)).status, 403, 'Only the AccessLobby website manages the key');
    assert.equal((await call('/v1/account/recovery/key', await token('accesslobby-web', now - 3600), {})).body.error, 'recent_sign_in_required');
    const made = await call('/v1/account/recovery/key', web, {});
    assert.match(made.body.recoveryKey, /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/); assert.match(made.cache, /no-store/);
    assert.equal(JSON.stringify((await call('/v1/account/recovery', web)).body).includes(made.body.recoveryKey), false, 'A key is never shown again');
    const wrong = await call('/v1/public/account-recovery', undefined, { recoveryKey: Array(8).fill('0000').join('-'), newEmail: 'new@example.test' });
    assert.deepEqual([wrong.status, wrong.body.error], [401, 'recovery_key_not_accepted']);
    assert.equal((await call('/v1/me', web)).body.accountRecoveryOpen, undefined);
    const asked = await call('/v1/public/account-recovery', undefined, { recoveryKey: made.body.recoveryKey, newEmail: 'new@example.test' });
    assert.deepEqual([asked.status, asked.body.request.status], [200, 'requested']);
    assert.doesNotMatch(JSON.stringify(asked.body), /new@example|personId/, 'The answer names neither the address nor the person');
    assert.equal((await call('/v1/public/account-recovery/status', undefined, { recoveryKey: made.body.recoveryKey })).body.request.id, asked.body.request.id);
    assert.equal((await call('/v1/me', web)).body.accountRecoveryOpen, true);
    assert.equal((await call('/v1/me', other)).body.accountRecoveryOpen, undefined, 'Other apps are not told');
    // REG-002: the same goes for a new account, and it stops being new after a day.
    assert.equal((await call('/v1/me', web)).body.newAccount, true);
    assert.equal((await call('/v1/me', other)).body.newAccount, undefined);
    await db.pool.query("UPDATE persons SET created_at=now()-interval '25 hours' WHERE id=$1", [(await call('/v1/me', web)).body.person.id]);
    assert.equal((await call('/v1/me', web)).body.newAccount, undefined);
    assert.equal((await call('/v1/admin/recovery-requests', web)).status, 403);
    assert.equal((await call(`/v1/admin/recovery-requests/${asked.body.request.id}/decision`, web, { action: 'decline', reference: 'ticket:1' })).status, 403);
    assert.equal((await call('/v1/account/recovery/cancel', web, { requestId: asked.body.request.id })).body.request.status, 'cancelled');
    // The stopped key still reads its own result, and opens nothing new.
    assert.equal((await call('/v1/public/account-recovery/status', undefined, { recoveryKey: made.body.recoveryKey })).body.request.status, 'cancelled');
    assert.equal((await call('/v1/public/account-recovery', undefined, { recoveryKey: made.body.recoveryKey, newEmail: 'new@example.test' })).status, 401);
    assert(!log.includes(made.body.recoveryKey) && !log.includes('new@example.test'), 'Neither the key nor the address is logged');
  } finally {
    if (api.exitCode === null) { const exited = once(api, 'exit'); api.kill('SIGTERM'); const timer = setTimeout(() => api.kill('SIGKILL'), 3000); await exited; clearTimeout(timer); }
    iam.close(); await db.close();
  }
});
