import type { AuthenticatedSubject } from './auth.js';
import type { OperatorStore } from './operators.js';
import { sameAddress } from './application-changes.js';

export const operatorWaitingContract = 'accesslobby.operator-waiting.v0.1' as const;
export type OperatorQueue = 'recovery' | 'approvals' | 'deletions' | 'reports' | 'agents' | 'changes' | 'owners';
interface QueueRow { queue: OperatorQueue; count: number; since: Date | null; lapses: Date | null }

/** REC-001: what waits for an operator now, on the console's first page.
 * Counts and dates only; each queue's own page shows whose requests they are.
 * A recovery request counts only while an operator can act on it: before the
 * notice, and again once the wait is over; an owner request (OWN-003) likewise,
 * and while a code still has to be sent. `lapsesAt` is when the first one
 * closes by itself. */
export class OperatorWaitingStore {
  constructor(private readonly operators: OperatorStore) {}

  async summary(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const rows = (await db.query<QueueRow>(`
        SELECT 'recovery' AS queue,count(*)::int AS count,min(COALESCE(wait_ends_at,requested_at)) AS since,min(expires_at) AS lapses
          FROM account_recovery_requests WHERE closed_at IS NULL AND expires_at>clock_timestamp()
            AND (wait_ends_at IS NULL OR wait_ends_at<=clock_timestamp())
        UNION ALL SELECT 'owners',count(*)::int,min(COALESCE(wait_ends_at,proven_at,requested_at)),min(expires_at) FROM organization_owner_requests
          WHERE closed_at IS NULL AND expires_at>clock_timestamp() AND (status='proven' OR (status='proof' AND proof_kind='contact' AND code_sent_at IS NULL)
            OR (status='waiting' AND wait_ends_at<=clock_timestamp()))
        UNION ALL SELECT 'approvals',count(*)::int,min(requested_at),min(expires_at) FROM operator_action_requests a
          WHERE status='waiting' AND expires_at>clock_timestamp() AND (kind<>'account_deletion' OR EXISTS(
            SELECT 1 FROM account_deletion_requests d WHERE d.id::text=a.details->>'requestId' AND d.status='requested'))
        UNION ALL SELECT 'deletions',count(*)::int,min(requested_at),NULL FROM account_deletion_requests WHERE status='requested'
        UNION ALL SELECT 'reports',count(*)::int,min(created_at),NULL FROM organization_invitation_reports WHERE status='open'
        UNION ALL SELECT 'agents',count(*)::int,min(created_at),NULL FROM machine_identities WHERE status='requested'
        UNION ALL SELECT 'changes',count(*)::int,min(COALESCE(origin_verified_at,requested_at)),NULL FROM application_change_requests
          WHERE status='requested' AND (origin_verified_at IS NOT NULL OR ${sameAddress})`)).rows;
      return { contract: operatorWaitingContract, queues: rows.map(row => ({ queue: row.queue, count: row.count,
        since: row.since?.toISOString() ?? null, lapsesAt: row.lapses?.toISOString() ?? null })) };
    }, auth);
  }
}
