/**
 * DIR-002: the private, always-on writer of longer app descriptions.
 *
 * It runs as its own process with no HTTP port. It holds the AI provider's key
 * and the least-privilege database role, and nothing of IAM. Without a key it
 * waits and writes nothing, so the directory works on short descriptions.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { Pool } from 'pg';
import { AiSpending, notBilled, type WriterState } from './ai-spending.js';
import { databaseUrl } from './database-url.js';
import { anthropicAsk, DescriptionError, writeDescription, type Ask } from './description-writer.js';
import { DescriptionQueue } from './long-descriptions.js';

/** The health check reads it, as it does for the activation worker. */
export const aliveFile = join(homedir(), '.accesslobby-description-writer.alive');

export function parseDailyLimit(value: string | undefined): number {
  if (value === undefined || value === '') return 3;
  if (!/^(0|[1-9][0-9]{0,2})$/.test(value) || Number(value) > 500) throw new Error('DESCRIPTION_WRITER_MAX_PER_DAY must be 0 to 500');
  return Number(value);
}

/** From a file or the environment. Never logged. */
export function providerKey(env: NodeJS.ProcessEnv = process.env): string | null {
  let value = env.ANTHROPIC_API_KEY ?? '';
  if (!value && env.ANTHROPIC_API_KEY_FILE) {
    try { value = readFileSync(env.ANTHROPIC_API_KEY_FILE, 'utf8').trim(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  if (value && !/^[\x21-\x7e]{20,300}$/.test(value)) throw new Error('ANTHROPIC_API_KEY is not a usable key');
  return value || null;
}

export type TickResult = { state: 'not_set_up' | 'key_not_usable' | 'switched_off' | 'month_limit' | 'limited' | 'idle' } |
  { state: 'written' | 'not_published' | 'failed'; appId: string; reason?: string; usage?: object };

/** In words an operator can act on; the provider's own message is never kept. */
export function failureReason(error: unknown): string {
  if (error instanceof DescriptionError) return error.code;
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return 'provider_refused_key';
  if (error instanceof Anthropic.APIError) {
    if (error.status === 402 || (error.status === 400 && /credit balance|billing|quota/i.test(error.message))) return 'provider_no_credit';
    if (error.status === 429) return 'provider_rate_limit';
    if (error.status === 503 || error.status === 529) return 'provider_overloaded';
  }
  return error instanceof Anthropic.AnthropicError ? 'provider_unavailable' : 'unexpected';
}

/** One pass: at most one app, within the operators' switch, the monthly and the daily limit. */
export async function tick(queue: DescriptionQueue, ask: Ask | null, dailyLimit: number, spending: AiSpending,
  withoutKey: 'not_set_up' | 'key_not_usable' = 'not_set_up'): Promise<TickResult> {
  const waiting = async <T extends WriterState & TickResult['state']>(state: T) => { await spending.report(state, dailyLimit); return { state } as TickResult; };
  if (!ask) return waiting(withoutKey);
  const blocked = await spending.blocked();
  if (blocked) return waiting(blocked);
  if (await queue.startedToday() >= dailyLimit) return waiting('limited');
  const lease = await queue.claim();
  if (!lease) return waiting('idle');
  await spending.report('writing', dailyLimit);
  // One answer can take longer than the lease.
  const pulse = setInterval(() => { Promise.all([queue.renew(lease), spending.report('writing', dailyLimit)]).catch(() => { /* The next one may succeed. */ }); }, 60_000);
  let result;
  try {
    result = await writeDescription(lease, async params => {
      if (!await queue.renew(lease)) throw new DescriptionError('not_needed', false);
      return spending.record('app_description', lease.appId, () => ask(params));
    });
  } catch (error) {
    const reason = failureReason(error);
    // A wrong key, an empty balance or an outage is no fault of the app, which keeps
    // its place. An answer that broke off may have cost money, so it counts as a try.
    await queue.fail(lease, reason, error instanceof DescriptionError ? error.retry ? 'retry' : 'stop'
      : notBilled(error) ? 'provider' : error instanceof Anthropic.AnthropicError ? 'retry' : 'stop');
    return { state: 'failed', appId: lease.appId, reason };
  } finally { clearInterval(pulse); }
  return { state: await queue.finish(lease, result.written) ? 'written' : 'not_published', appId: lease.appId, usage: result.usage };
}

async function main() {
  const connection = databaseUrl();
  if (!connection) throw new Error('DATABASE_URL (or DATABASE_URL_FILE) is required');
  const pool = new Pool({ connectionString: connection, max: 2 }), queue = new DescriptionQueue(pool), spending = new AiSpending(pool);
  pool.on('error', () => { /* A dropped idle connection is retried on the next pass. */ });
  const dailyLimit = parseDailyLimit(process.env.DESCRIPTION_WRITER_MAX_PER_DAY);
  // A mistyped key must not make a whole deployment look broken: say so and wait.
  let key: string | null = null, keyState = 'not_set_up';
  try { key = providerKey(); if (key) keyState = 'set'; } catch { keyState = 'not_usable'; }
  const ask = key ? anthropicAsk(key) : null;
  let stopping = false, wake: (() => void) | undefined;
  const stop = () => { stopping = true; wake?.(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  // A long answer must not look like a dead process.
  const alive = () => writeFileSync(aliveFile, String(Date.now()), { mode: 0o600 });
  alive(); const pulse = setInterval(alive, 15_000);
  console.info(JSON.stringify({ worker: 'description-writer', started: true, key: keyState, dailyLimit }));
  let last = '';
  while (!stopping) {
    try {
      const line = JSON.stringify(await tick(queue, ask, dailyLimit, spending, keyState === 'not_usable' ? 'key_not_usable' : 'not_set_up'));
      if (line !== last) console.info(line);
      last = line;
    } catch { console.error(JSON.stringify({ state: 'database_unavailable' })); }
    if (!stopping) await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, 30_000); });
  }
  clearInterval(pulse); await pool.end();
}

if (process.argv[1]?.endsWith('/description-service.js') || process.argv[1]?.endsWith('/description-service.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Description writer failed to start'); process.exitCode = 1; });
}
