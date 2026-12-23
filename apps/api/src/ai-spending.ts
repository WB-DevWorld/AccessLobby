import Anthropic from '@anthropic-ai/sdk';
import type { Pool, PoolClient } from 'pg';

/**
 * AIC-001: what AI may spend, and what it has spent. The private writer reads
 * the operators' switch and limit here before each app, and records every
 * request to the provider here.
 */

/** The owner's limit for all AI in AccessLobby. Operators can set less, never more. */
export const monthlyCeilingUsd = 20;
/** Held back for one request until its real cost is known, and kept when it never is. */
export const reserveMicros = 1_000_000;
/** The writer reports at least this often, so an older report means it is not running. */
export const writerStaleSeconds = 180;

type Message = Anthropic.Beta.BetaMessage;
type Db = Pick<Pool | PoolClient, 'query'>;
export interface AiSetting { enabled: boolean; monthlyLimitUsd: number }
export type WriterState = 'not_set_up' | 'key_not_usable' | 'switched_off' | 'month_limit' | 'limited' | 'idle' | 'writing';

/** On, up to the ceiling, until an operator says otherwise. Without a key nothing runs. */
export async function aiSetting(db: Db): Promise<AiSetting> {
  const row = (await db.query<{ enabled: boolean; monthly_limit_usd: number }>('SELECT enabled,monthly_limit_usd FROM platform_ai_setting WHERE singleton')).rows[0];
  return { enabled: row?.enabled ?? true, monthlyLimitUsd: Math.min(row?.monthly_limit_usd ?? monthlyCeilingUsd, monthlyCeilingUsd) };
}

/** Since the first of the month, UTC. Unsettled requests count with their reserve. */
export async function spentThisMonth(db: Db): Promise<number> {
  return Number((await db.query<{ micros: string }>(`SELECT COALESCE(sum(cost_micros),0)::text AS micros FROM ai_requests
    WHERE started_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`)).rows[0]!.micros);
}

/** Is there room for one more request under the limit? */
export const withinMonth = (spentMicros: number, limitUsd: number) => spentMicros + reserveMicros <= limitUsd * 1_000_000;

/** US dollars per million tokens, which is also millionths of a dollar per token.
 * platform.claude.com/docs/en/about-claude/pricing, read 23 December 2026. */
const prices: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 10 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 10 },
};
/** A model that is not in the list counts at the highest price on that page. */
const unlisted = { input: 10, output: 50, cacheRead: 1, cacheWrite: 20 };
const searchMicros = 10_000;

type Tokens = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
const tokenCost = (usage: Tokens, model: string | null | undefined) => {
  const price = model && Object.hasOwn(prices, model) ? prices[model]! : unlisted;
  return usage.input_tokens * price.input + usage.output_tokens * price.output +
    (usage.cache_creation_input_tokens ?? 0) * price.cacheWrite + (usage.cache_read_input_tokens ?? 0) * price.cacheRead;
};

export interface RequestCost { micros: number; model: string; inputTokens: number; outputTokens: number; searches: number }
/** Null when the answer does not say what it used. A refused model that handed
 * over to another is billed too, and is listed only under `iterations`. */
export function requestCost(message: Message): RequestCost | null {
  const { usage, model } = message;
  if (!usage || !Number.isSafeInteger(usage.input_tokens) || !Number.isSafeInteger(usage.output_tokens)) return null;
  const searches = usage.server_tool_use?.web_search_requests ?? 0;
  const parts = (usage.iterations ?? []).reduce((sum, part) => sum + tokenCost(part, 'model' in part ? part.model : null), 0);
  return { micros: Math.ceil(Math.max(tokenCost(usage, model), parts)) + searches * searchMicros, model,
    inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens, searches };
}

/** The provider answered with an error, or was never reached. A timeout or an answer cut off midway may still be charged. */
export function notBilled(error: unknown): boolean {
  return error instanceof Anthropic.APIError && (typeof error.status === 'number' ||
    (error instanceof Anthropic.APIConnectionError && !(error instanceof Anthropic.APIConnectionTimeoutError)));
}

export class AiSpending {
  constructor(private readonly pool: Pool) {}

  /** Null when the writer may start another app. */
  async blocked(): Promise<'switched_off' | 'month_limit' | null> {
    const setting = await aiSetting(this.pool);
    if (!setting.enabled) return 'switched_off';
    return withinMonth(await spentThisMonth(this.pool), setting.monthlyLimitUsd) ? null : 'month_limit';
  }

  /** Sends one request and records what it cost, whatever became of it. */
  async record(feature: string, appId: string, send: () => Promise<Message>): Promise<Message> {
    const id = (await this.pool.query<{ id: string }>('INSERT INTO ai_requests(feature,application_id,cost_micros) VALUES($1,$2,$3) RETURNING id',
      [feature, appId, reserveMicros])).rows[0]!.id;
    let message: Message;
    try { message = await send(); }
    catch (error) {
      await this.settle(id, notBilled(error) ? 'not_billed' : 'unknown', null);
      throw error;
    }
    const cost = requestCost(message);
    await this.settle(id, cost ? 'answered' : 'unknown', cost);
    return message;
  }

  private async settle(id: string, state: 'answered' | 'not_billed' | 'unknown', cost: RequestCost | null) {
    await this.pool.query(`UPDATE ai_requests SET state=$2,cost_micros=CASE $2 WHEN 'answered' THEN $3::bigint WHEN 'not_billed' THEN 0 ELSE cost_micros END,
      model=$4,input_tokens=$5,output_tokens=$6,searches=$7,settled_at=clock_timestamp() WHERE id=$1`,
    [id, state, cost?.micros ?? null, cost?.model ?? null, cost?.inputTokens ?? null, cost?.outputTokens ?? null, cost?.searches ?? null]);
  }

  async report(state: WriterState, dailyLimit: number): Promise<void> {
    await this.pool.query(`INSERT INTO ai_writer_report(state,daily_limit) VALUES($1,$2)
      ON CONFLICT(singleton) DO UPDATE SET state=EXCLUDED.state,daily_limit=EXCLUDED.daily_limit,seen_at=clock_timestamp()`, [state, dailyLimit]);
  }
}
