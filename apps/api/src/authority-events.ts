import type { Pool } from 'pg';

/**
 * EVT-001 (audit EX07). Database triggers (migration 034) write each
 * authority change and its event in one transaction. This module delivers
 * those events to enrolled apps and nothing more:
 *
 * - A notice asks the recipient to re-read current authority. It carries the
 *   event ID, the recipient-scoped stream, revision, kind and time, and never
 *   a grant, a person's identity or a membership list.
 * - A delivery is leased before sending and settled after, with no database
 *   lock held during the send. A retry after a crash or failure reuses the
 *   same event ID, so a recipient can drop duplicates.
 * - Pausing delivery means not running the publisher. Committed events and
 *   their retry state stay; fresh checks at the recipient stay mandatory.
 *
 * No transport is configured in any deployment yet: no public callback and
 * no service credentials (EX07 scope). Tests use the in-process transport.
 */
export const authorityNoticeContract = 'accesslobby.authority-notice.v0.1' as const;

export type AuthorityNotice = {
  contract: typeof authorityNoticeContract;
  eventId: string;
  audience: string;
  stream: { kind: 'organization' | 'application' | 'person'; id: string };
  revision: string;
  kind: string;
  recordedAt: string;
};

export type DeliveryOutcome = { status: 'accepted' } | { status: 'refused' | 'failed'; reason: string };
export interface AuthorityTransport {
  send(applicationId: string, notice: AuthorityNotice): Promise<DeliveryOutcome>;
}

type Options = { batch?: number; leaseSeconds?: number; maxAttempts?: number; now?: () => Date };
type Claimed = { event_id: string; application_id: string; attempts: number; scope_kind: AuthorityNotice['stream']['kind'];
  scope_id: string; revision: string; kind: string; recorded_at: Date };
const reasonPattern = /^[a-z_]{1,64}$/;

/** Retry delay after `attempts` failed sends: 30 s doubling, at most one hour. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
}

export class AuthorityEventPublisher {
  private readonly batch: number; private readonly leaseSeconds: number; private readonly maxAttempts: number;
  private readonly now: () => Date;
  constructor(private readonly pool: Pool, private readonly transport: AuthorityTransport, options: Options = {}) {
    this.batch = options.batch ?? 25; this.leaseSeconds = options.leaseSeconds ?? 60;
    this.maxAttempts = options.maxAttempts ?? 8; this.now = options.now ?? (() => new Date());
  }

  /** Leases due deliveries, sends each once, and settles it. Returns how many were sent. */
  async runOnce(): Promise<number> {
    const now = this.now();
    const claimed = (await this.pool.query<Claimed>(
      `WITH due AS (
         SELECT d.event_id, d.application_id FROM authority_event_deliveries d
         WHERE d.status = 'pending' AND d.next_attempt_at <= $1 AND (d.lease_until IS NULL OR d.lease_until <= $1)
         ORDER BY d.next_attempt_at, d.event_id LIMIT $2 FOR UPDATE SKIP LOCKED)
       UPDATE authority_event_deliveries d SET lease_until = $1::timestamptz + make_interval(secs => $3), attempts = d.attempts + 1
       FROM due, authority_events e
       WHERE d.event_id = due.event_id AND d.application_id = due.application_id AND e.id = d.event_id
       RETURNING d.event_id, d.application_id, d.attempts, e.scope_kind, e.scope_id, e.revision::text AS revision, e.kind, e.recorded_at`,
      [now, this.batch, this.leaseSeconds])).rows;
    for (const row of claimed) {
      let outcome: DeliveryOutcome;
      try { outcome = await this.transport.send(row.application_id, noticeFor(row)); }
      catch { outcome = { status: 'failed', reason: 'transport_error' }; }
      await this.settle(row, outcome);
    }
    return claimed.length;
  }

  private async settle(row: Claimed, outcome: DeliveryOutcome) {
    const reason = outcome.status === 'accepted' ? null : reasonPattern.test(outcome.reason) ? outcome.reason : 'unexplained';
    const finalFailure = outcome.status === 'refused' || row.attempts >= this.maxAttempts;
    // Settles only the lease this run took: a later run's lease is left alone.
    await this.pool.query(
      `UPDATE authority_event_deliveries SET lease_until = NULL, last_failure = $4,
         status = CASE WHEN $3 = 'accepted' THEN 'delivered' WHEN $5 AND $3 = 'refused' THEN 'refused' WHEN $5 THEN 'escalated' ELSE 'pending' END,
         delivered_at = CASE WHEN $3 = 'accepted' THEN clock_timestamp() ELSE NULL END,
         next_attempt_at = CASE WHEN $3 = 'accepted' OR $5 THEN next_attempt_at ELSE $7::timestamptz + make_interval(secs => $8) END
       WHERE event_id = $1 AND application_id = $2 AND attempts = $6 AND status = 'pending'`,
      [row.event_id, row.application_id, outcome.status, reason, finalFailure, row.attempts, this.now(), retryDelaySeconds(row.attempts)]);
  }
}

export function noticeFor(row: Pick<Claimed, 'event_id' | 'application_id' | 'scope_kind' | 'scope_id' | 'revision' | 'kind' | 'recorded_at'>): AuthorityNotice {
  return { contract: authorityNoticeContract, eventId: row.event_id, audience: row.application_id,
    stream: { kind: row.scope_kind, id: row.scope_id }, revision: String(row.revision), kind: row.kind,
    recordedAt: new Date(row.recorded_at).toISOString() };
}

/** Routes notices to handlers registered in this process, for conformance tests. */
export class InProcessAuthorityTransport implements AuthorityTransport {
  private readonly handlers = new Map<string, (notice: AuthorityNotice) => Promise<DeliveryOutcome>>();
  register(applicationId: string, handler: (notice: AuthorityNotice) => Promise<DeliveryOutcome>) {
    this.handlers.set(applicationId, handler);
  }
  async send(applicationId: string, notice: AuthorityNotice): Promise<DeliveryOutcome> {
    const handler = this.handlers.get(applicationId);
    return handler ? handler(notice) : { status: 'failed', reason: 'recipient_unavailable' };
  }
}
