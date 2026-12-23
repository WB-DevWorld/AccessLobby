export const operatorDirectoryContract = 'accesslobby.operator-directory.v0.1';
import { operatorRoles } from './admin-model';
export const directoryRoles = operatorRoles;
export type DirectoryRole = typeof directoryRoles[number];
export interface OperatorDirectory {
  contract: typeof operatorDirectoryContract;
  operators: { personId: string; personStatus: 'active' | 'suspended'; grants: {
    role: DirectoryRole; grantedAt: string; revokedAt: string | null; expiresAt: string | null; ended: boolean; grantReference: string; revokeReference: string | null; effective: boolean;
  }[] }[];
  nextCursor: string | null;
}
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const date = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const reference = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(v);
export function operatorDirectoryPath(query: Record<string, unknown>, web = false, cursor?: string) {
  if (!query || Object.keys(query).some(k => !['q', 'role', 'state', 'after'].includes(k)) ||
      Object.values(query).some(v => v !== undefined && (typeof v !== 'string' || v.length > 120 || /[\x00-\x1f\x7f]/.test(v)))) return null;
  const q = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
  const role = query.role || '', state = query.state || 'active', after = cursor ?? query.after;
  if ((q && !/^[0-9a-f][0-9a-f-]{3,35}$/.test(q)) || (role && !directoryRoles.includes(role as DirectoryRole)) ||
      !['active', 'ended', 'revoked', 'all'].includes(state as string) || (after && !uuid(after))) return null;
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (role) params.set('role', String(role));
  params.set('state', String(state));
  if (after) params.set('after', String(after));
  return `${web ? '/admin/operators' : '/v1/admin/operators'}?${params}`;
}
export function parseOperatorDirectory(value: unknown): OperatorDirectory | null {
  const v = value as OperatorDirectory;
  if (!v || v.contract !== operatorDirectoryContract || !Array.isArray(v.operators) || v.operators.length > 25 ||
      (v.nextCursor !== null && !uuid(v.nextCursor))) return null;
  const seen = new Set<string>();
  for (const person of v.operators) {
    if (!person || !uuid(person.personId) || seen.has(person.personId) || !['active', 'suspended'].includes(person.personStatus) ||
        !Array.isArray(person.grants) || person.grants.length < 1 || person.grants.length > directoryRoles.length) return null;
    seen.add(person.personId);
    const roles = new Set<string>();
    for (const grant of person.grants) {
      if (!grant || !directoryRoles.includes(grant.role) || roles.has(grant.role) || !date(grant.grantedAt) ||
          (grant.revokedAt !== null && !date(grant.revokedAt)) || (grant.expiresAt !== null && !date(grant.expiresAt)) || typeof grant.ended !== 'boolean' || !reference(grant.grantReference) ||
          (grant.revokeReference !== null && !reference(grant.revokeReference)) ||
          grant.effective !== (person.personStatus === 'active' && grant.revokedAt === null && !grant.ended)) return null;
      roles.add(grant.role);
    }
  }
  return v;
}
