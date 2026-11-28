import { OperatorError, adminDirectoryStatus } from './operators.js';

export type AdminDirectoryKind = 'people' | 'organizations' | 'applications';
/** Call inside the authenticated boundary; never silently ignore query input. */
export function parseAdminDirectoryQuery(query: unknown, kind: AdminDirectoryKind) {
  if (typeof query !== 'object' || query === null || Array.isArray(query) ||
      Object.keys(query).some(key => !['q', 'after', 'status'].includes(key))) {
    throw new OperatorError(400, 'invalid_admin_query');
  }
  const source = query as Record<string, unknown>;
  if (Object.values(source).some(value => value !== undefined && typeof value !== 'string')) {
    throw new OperatorError(400, 'invalid_admin_query');
  }
  adminDirectoryStatus(kind, source.status);
  return { q: source.q, after: source.after, status: source.status };
}
