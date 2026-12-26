/**
 * ADR 034: the always-on private activation worker.
 *
 * It runs as its own service with no HTTP port, on the private network with the
 * identity database and IAM. It picks up jobs that operators queued in the
 * console and runs them through the same reviewed worker and provisioner as the
 * one-off private runner, so DNS proof, current review and authority, exact
 * client readback and the atomic commit are unchanged.
 *
 * Its IAM credential is a narrow service account in the first-party realm
 * (client `accesslobby-activation-worker`), created by iam-config from a secret
 * that only iam-config and this service receive. It is never the master admin
 * password, never reaches the public API, and its tokens live two minutes
 * without refresh. The operator's switch, a jobs-per-hour limit and the
 * operator audit trail bound what it does.
 */
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { createLocalJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { runActivationJob } from './activation-worker.js';
import { internalBase } from './provision-app.js';
import { databaseUrl } from './database-url.js';
import { workerSecret } from './worker-secret.js';
import { applicationChangesTick } from './application-change-worker.js';
import { applicationKeysTick } from './application-keys-worker.js';
import { machineSignInTick } from './machine-sign-in-worker.js';
import { testApplicationsTick } from './test-applications.js';
import { workerReportSeconds, type WorkerState } from './activation-automation.js';

export const workerClientId = 'accesslobby-activation-worker';
/** The realm-management roles the provisioner needs (ADR 016): client writes and protocol mappers. */
export const workerRoles = ['manage-clients', 'manage-realm', 'query-clients', 'view-clients'] as const;
/** In the unprivileged user's own home, not a shared temporary directory. The health check reads it. */
export const aliveFile = join(homedir(), '.accesslobby-activation-worker.alive');
const maxTokenSeconds = 300;

export interface WorkerConfig {
  pool: Pool; issuer: string; base: string; clientSecret: string | null; hourlyLimit: number;
  fetcher?: typeof fetch;
  /** Replaced only in tests. */
  verifyToken?: (token: string) => Promise<JWTPayload>;
  runJob?: typeof runActivationJob;
  lookupTxt?: (host: string) => Promise<string[][]>;
}

export type TickResult = { state: WorkerState; jobId?: string; outcome?: 'succeeded' | 'failed' | 'idle'; error?: string };

export function parseHourlyLimit(value: string | undefined): number {
  if (value === undefined || value === '') return 6;
  if (!/^[1-9][0-9]?$/.test(value) || Number(value) > 60) throw new Error('ACTIVATION_WORKER_MAX_JOBS_PER_HOUR must be 1 to 60');
  return Number(value);
}

export function parseClientSecret(value: string | undefined): string | null {
  if (!value) return null;
  if (value.length < 32 || value.length > 256 || !/^[A-Za-z0-9._~-]+$/.test(value)) {
    throw new Error('ACTIVATION_WORKER_CLIENT_SECRET must be 32 to 256 URL-safe characters');
  }
  return value;
}

async function report(pool: Pool, state: WorkerState, hourlyLimit: number) {
  await pool.query(`UPDATE activation_automation_setting SET worker_seen_at=now(),worker_state=$1,worker_hourly_limit=$2
    WHERE singleton`, [state, hourlyLimit]);
}

/** A two-minute token for the worker's own service account, checked before use. */
export async function workerToken(config: WorkerConfig): Promise<string> {
  const fetcher = config.fetcher ?? fetch;
  const base = internalBase(config.base);
  const issuer = new URL(config.issuer);
  if (issuer.pathname !== '/realms/accesslobby-first-party') throw new Error('Unexpected issuer realm');
  if (!config.clientSecret) throw new Error('Activation worker credential is not set up');
  const response = await fetcher(`${base}/realms/accesslobby-first-party/protocol/openid-connect/token`, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: workerClientId,
      client_secret: config.clientSecret }), redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Activation worker sign-in failed (${response.status})`);
  const token = await response.json() as { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown };
  if (typeof token.access_token !== 'string' || typeof token.expires_in !== 'number' || token.expires_in <= 0 ||
      token.expires_in > maxTokenSeconds || token.refresh_token !== undefined) {
    throw new Error('Expected a short-lived activation worker token without refresh');
  }
  const adminAudience = new URL('/admin/realms/accesslobby-first-party', config.issuer).href;
  let verify = config.verifyToken;
  if (!verify) {
    const keys = await fetcher(`${base}/realms/accesslobby-first-party/protocol/openid-connect/certs`,
      { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!keys.ok) throw new Error('Activation worker signing-key check failed');
    const jwks = createLocalJWKSet(await keys.json() as Parameters<typeof createLocalJWKSet>[0]);
    verify = async raw => (await jwtVerify(raw, jwks, { issuer: config.issuer, audience: adminAudience,
      algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'aud', 'iat', 'exp'] })).payload;
  }
  const payload = await verify(token.access_token);
  const roles = (payload.resource_access as Record<string, { roles?: unknown }> | undefined)?.['realm-management']?.roles;
  const now = Math.floor(Date.now() / 1000);
  // Exactly the expected roles: a wider grant on the account is refused, not used.
  if (payload.azp !== workerClientId || !Array.isArray(roles) || ![payload.aud].flat().includes(adminAudience) ||
      typeof payload.iat !== 'number' || typeof payload.exp !== 'number' || payload.iat > now + 5 || payload.exp <= now ||
      payload.exp - payload.iat > maxTokenSeconds ||
      JSON.stringify([...roles].sort()) !== JSON.stringify([...workerRoles])) {
    throw new Error('Activation worker token has unexpected permissions');
  }
  return token.access_token;
}

/** One pass: check the switch, the queue, the hourly limit and IAM, then run at most one job. */
export async function tick(config: WorkerConfig): Promise<TickResult> {
  const { pool, hourlyLimit } = config;
  const done = async (result: TickResult) => { await report(pool, result.state, hourlyLimit); return result; };
  const setting = await pool.query<{ enabled: boolean }>('SELECT enabled FROM activation_automation_setting WHERE singleton');
  if (setting.rows[0]?.enabled !== true) return done({ state: 'paused' });
  if (!config.clientSecret) return done({ state: 'not_set_up' });
  const next = await pool.query<{ id: string; review_reference: string }>(`SELECT id,review_reference FROM application_activation_jobs
    WHERE status='queued' OR (status='running' AND lease_expires_at<=clock_timestamp()) ORDER BY created_at,id LIMIT 1`);
  const job = next.rows[0];
  if (!job) return done({ state: 'idle', outcome: 'idle' });
  const runs = await pool.query<{ count: string }>(`SELECT count(*) FROM operator_audit_events
    WHERE action='application.activation_job.automatic_run' AND occurred_at > now() - interval '1 hour'`);
  if (Number(runs.rows[0]!.count) >= hourlyLimit) return done({ state: 'limited' });
  // Sign in before claiming, so an IAM or credential problem never spends one of the job's five attempts.
  let token: string, issuedAt = Date.now();
  try { token = await workerToken(config); }
  catch { return done({ state: 'iam_unavailable' }); }
  await report(pool, 'running', hourlyLimit);
  await pool.query(`INSERT INTO operator_audit_events(action,target_type,target_id,reference)
    VALUES('application.activation_job.automatic_run','activation_job',$1,$2)`, [job.id, job.review_reference]);
  const tokenProvider = async () => {
    if (Date.now() - issuedAt < 60_000) return token;
    issuedAt = Date.now(); token = await workerToken(config); return token;
  };
  const result = await (config.runJob ?? runActivationJob)(pool, { issuer: config.issuer, base: config.base,
    fetcher: config.fetcher, lookupTxt: config.lookupTxt, tokenProvider }, job.id);
  return done({ state: 'idle', jobId: job.id, outcome: result.state,
    ...(result.state === 'failed' ? { error: (result as { error?: string }).error } : {}) });
}

async function main() {
  const connection = databaseUrl(), issuer = process.env.OIDC_ISSUER;
  if (!connection || !issuer) throw new Error('DATABASE_URL (or DATABASE_URL_FILE) and OIDC_ISSUER are required');
  const config: WorkerConfig = {
    pool: new Pool({ connectionString: connection, max: 3 }), issuer,
    base: internalBase(process.env.IAM_INTERNAL_URL ?? 'http://iam:8080'),
    clientSecret: parseClientSecret(workerSecret()),
    hourlyLimit: parseHourlyLimit(process.env.ACTIVATION_WORKER_MAX_JOBS_PER_HOUR),
  };
  config.pool.on('error', () => { /* A dropped idle connection is retried on the next pass. */ });
  let stopping = false, wake: (() => void) | undefined;
  const stop = () => { stopping = true; wake?.(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  console.info(JSON.stringify({ worker: workerClientId, started: true, credential: config.clientSecret ? 'set' : 'not_set_up',
    hourlyLimit: config.hourlyLimit }));
  let last = '';
  while (!stopping) {
    let delay = workerReportSeconds * 1000;
    try {
      const result = await tick(config);
      writeFileSync(aliveFile, String(Date.now()), { mode: 0o600 });
      // Log changes and job outcomes only: no token, URL or exception text.
      const line = JSON.stringify(result);
      if (result.jobId || line !== last) console.info(line);
      last = line;
      if (result.jobId) delay = 1000;
      // DEV-003: the same switch and credential also cover the keys an app's managers set.
      if (!['paused', 'not_set_up', 'iam_unavailable'].includes(result.state)) {
        const keys = await applicationKeysTick(config, () => workerToken(config));
        if (keys.keys !== 'idle') { console.info(JSON.stringify(keys)); delay = 1000; }
        // CHG-001: and the addresses of apps whose owner is moving them.
        const change = await applicationChangesTick(config, () => workerToken(config));
        if (change.change !== 'idle') { console.info(JSON.stringify(change)); delay = 1000; }
        // MID-002: and services and AI agents.
        const machine = await machineSignInTick(config, () => workerToken(config));
        if (machine.machine !== 'idle') { console.info(JSON.stringify(machine)); delay = 1000; }
        // TST-001: and test apps, which need no review.
        const test = await testApplicationsTick(config, () => workerToken(config));
        if (test.test !== 'idle') { console.info(JSON.stringify(test)); delay = 1000; }
      }
    } catch {
      console.error(JSON.stringify({ state: 'database_unavailable' }));
    }
    await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, delay); });
  }
  await config.pool.end();
}

if (process.argv[1]?.endsWith('/activation-service.js') || process.argv[1]?.endsWith('/activation-service.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Activation worker failed to start'); process.exitCode = 1; });
}
