import { adminListPath } from './admin-model';

export type AdminDirectoryKind = 'people' | 'organizations' | 'applications';
export type AdminDirectoryQuery = Record<string, string | string[] | undefined>;

/** Next exposes repeated query keys as arrays; none may be silently ignored. */
export function adminDirectoryQuery(kind: AdminDirectoryKind, value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
      Object.keys(value).some(key => !['q', 'after', 'status'].includes(key))) return null;
  const query = value as Record<string, unknown>;
  const path = adminListPath(kind, query.q, query.after, query.status);
  return path ? { path, q: query.q, after: query.after, status: query.status } : null;
}

export function adminDirectoryFirstHref(kind: AdminDirectoryKind, q: unknown, status?: unknown): string | null {
  return adminListPath(kind, q, undefined, status)?.replace('/v1/admin/', '/admin/') ?? null;
}
