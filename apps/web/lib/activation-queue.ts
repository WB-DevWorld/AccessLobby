import { adminUuid } from './admin-model';
import type { ActivationJob } from './activation-model';

export type ActivationQueueFilters = { status?: ActivationJob['status']; applicationId?: string };
export type ActivationQueueQuery = ActivationQueueFilters & { after?: string };
const statuses = ['queued', 'running', 'succeeded', 'failed'];

export function parseActivationQueueQuery(source: unknown = {}): ActivationQueueQuery | null {
  if (typeof source !== 'object' || source === null || Array.isArray(source) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(source))) return null;
  const query: ActivationQueueQuery = {};
  for (const [key, value] of Object.entries(source)) {
    if (!['status', 'applicationId', 'after'].includes(key) || typeof value !== 'string' || value.length > 80 || /[\x00-\x1f\x7f]/.test(value)) return null;
    const text = value.trim();
    if (!text) continue;
    if (key === 'status') {
      if (!statuses.includes(text)) return null;
      query.status = text as ActivationJob['status'];
    } else {
      if (!adminUuid(text)) return null;
      if (key === 'after') query.after = text.toLowerCase();
      else query.applicationId = text.toLowerCase();
    }
  }
  return query;
}

function search(query: ActivationQueueQuery): string {
  const params = new URLSearchParams();
  for (const key of ['status', 'applicationId', 'after'] as const) if (query[key]) params.set(key, query[key]!);
  return params.size ? `?${params}` : '';
}
export function activationQueueApiPath(query: ActivationQueueQuery): string {
  return `/v1/admin/activation-jobs${search(query)}`;
}
export function activationQueueHref(query: ActivationQueueQuery, after: string | null = null): string {
  return `/admin/activations${search({ ...query, after: after ?? undefined })}`;
}

/** A filtered page must acknowledge its filters, including an empty result. */
export function activationQueueFiltersMatch(value: unknown, expected: ActivationQueueQuery): boolean {
  const { after: _after, ...filters } = expected;
  if (value === undefined) return Object.keys(filters).length === 0;
  if (typeof value !== 'object' || value === null ||
      Object.keys(value).some(key => !['status', 'applicationId'].includes(key))) return false;
  const parsed = parseActivationQueueQuery(value);
  return parsed !== null &&
    Object.keys(parsed).length === Object.keys(filters).length &&
    parsed.status === filters.status && parsed.applicationId === filters.applicationId;
}

export function activationRetryLabel(job: Pick<ActivationJob, 'status' | 'retryable' | 'attempt' | 'maxAttempts'>): string {
  if (job.status !== 'failed') return 'No retry action';
  return job.retryable && job.attempt < job.maxAttempts ? 'Inspect before retrying' : 'Private investigation required';
}
