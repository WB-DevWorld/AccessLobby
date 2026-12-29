/** What waits for an operator now, for the console's first page (REC-001). */
export const operatorWaitingContract = 'accesslobby.operator-waiting.v0.1';
export const operatorQueues = {
  recovery: { title: 'Recovery requests', href: '/admin/recovery-requests' },
  owners: { title: 'New owner requests', href: '/admin/owner-requests' },
  approvals: { title: 'Approvals', href: '/admin/approvals' },
  changes: { title: 'App changes', href: '/admin/changes' },
  deletions: { title: 'Deletion requests', href: '/admin/deletion-requests' },
  reports: { title: 'Reported invitations', href: '/admin/invitation-reports' },
  agents: { title: 'Services and agents', href: '/admin/agents' },
} as const;
export type OperatorQueue = keyof typeof operatorQueues;
export type WaitingQueue = { queue: OperatorQueue; count: number; since: string; lapsesAt: string | null };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

/** Only the queues with something in them. A queue missing from the answer makes the whole answer unreadable, never "nothing waiting". */
export function parseOperatorWaiting(value: unknown): WaitingQueue[] | null {
  if (!record(value) || value.contract !== operatorWaitingContract || !Array.isArray(value.queues)) return null;
  const found = new Map<OperatorQueue, WaitingQueue | null>();
  for (const item of value.queues) {
    if (!record(item) || typeof item.queue !== 'string' || !Object.hasOwn(operatorQueues, item.queue) || found.has(item.queue as OperatorQueue) ||
        typeof item.count !== 'number' || !Number.isSafeInteger(item.count) || item.count < 0 || !(item.lapsesAt === null || date(item.lapsesAt))) return null;
    const queue = item.queue as OperatorQueue;
    if (item.count === 0) found.set(queue, null);
    else if (date(item.since)) found.set(queue, { queue, count: item.count, since: item.since, lapsesAt: item.lapsesAt });
    else return null;
  }
  const names = Object.keys(operatorQueues) as OperatorQueue[];
  return names.every(name => found.has(name)) ? names.flatMap(name => found.get(name) ?? []) : null;
}
