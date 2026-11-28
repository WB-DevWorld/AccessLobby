export const accountApplicationAccessContract = 'accesslobby.account-application-access.v0.1' as const;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const nullableDate = (value: unknown): value is string | null => value === null || date(value);
export type AccountAppAccessReason = 'application_unavailable' | 'authenticated_open' | 'grant_active' | 'grant_expired' | 'grant_revoked';
export type AccountAppGrant = { application: { id: string; clientId: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled';
  admission: 'authenticated_open' | 'grant_required'; trustClass: 'unreviewed' | 'first_party' | 'external' };
  grant: { status: 'active' | 'expired' | 'revoked'; grantedAt: string; expiresAt: string | null; revokedAt: string | null };
  admitted: boolean; reason: AccountAppAccessReason; launchUrl?: string };
export type AccountApplicationAccess = { grants: AccountAppGrant[]; nextCursor: string | null };
export const accountAppAccessReasonText: Record<AccountAppAccessReason, string> = {
  application_unavailable: 'App currently unavailable', authenticated_open: 'Entry open to signed-in people', grant_active: 'Entry granted',
  grant_expired: 'Grant expired', grant_revoked: 'Grant revoked',
};
function launch(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f\\*]/.test(value) || value.includes('?') || value.includes('#')) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.href === value && !url.username && !url.password && url.hostname.includes('.') &&
      !/^\d+(?:\.\d+){3}$/.test(url.hostname) && !url.hostname.endsWith('.localhost') &&
      !/\.(?:local|internal|lan|home)$/i.test(url.hostname) && !url.pathname.includes('//') && !/%2f|%5c|%0[0-9a-f]|%1[0-9a-f]|%7f/i.test(url.pathname);
  } catch { return false; }
}

export function parseAccountApplicationAccess(value: unknown): AccountApplicationAccess | null {
  if (!record(value) || value.contract !== accountApplicationAccessContract || !Array.isArray(value.grants) || value.grants.length > 25 ||
      !(value.nextCursor === null || uuid(value.nextCursor))) return null;
  const grants: AccountAppGrant[] = [];
  for (const item of value.grants) {
    if (!record(item) || !record(item.application) || !record(item.grant)) return null;
    const app = item.application, grant = item.grant;
    if (!uuid(app.id) || typeof app.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(app.clientId) ||
        typeof app.name !== 'string' || app.name.length < 2 || app.name.length > 120 || /[\x00-\x1f\x7f]/.test(app.name) ||
        typeof app.status !== 'string' || !['requested', 'active', 'suspended', 'cancelled'].includes(app.status) ||
        (app.admission !== 'authenticated_open' && app.admission !== 'grant_required') || typeof app.trustClass !== 'string' ||
        !['unreviewed', 'first_party', 'external'].includes(app.trustClass) || typeof grant.status !== 'string' ||
        !['active', 'expired', 'revoked'].includes(grant.status) || !date(grant.grantedAt) || !nullableDate(grant.expiresAt) || !nullableDate(grant.revokedAt) ||
        (grant.status === 'expired' && grant.expiresAt === null) || typeof item.admitted !== 'boolean' || typeof item.reason !== 'string') return null;
    const available = app.status === 'active' && app.trustClass === 'first_party';
    const admitted = available && (app.admission === 'authenticated_open' || grant.status === 'active');
    const reason: AccountAppAccessReason = !available ? 'application_unavailable' : app.admission === 'authenticated_open' ? 'authenticated_open' :
      grant.status === 'active' ? 'grant_active' : grant.status === 'expired' ? 'grant_expired' : 'grant_revoked';
    if (item.admitted !== admitted || item.reason !== reason || ('launchUrl' in item &&
        (!admitted || ['accesslobby-web', 'accesslobby-api'].includes(app.clientId) || !launch(item.launchUrl)))) return null;
    grants.push({ application: { id: app.id, clientId: app.clientId, name: app.name, status: app.status as AccountAppGrant['application']['status'],
      admission: app.admission, trustClass: app.trustClass as AccountAppGrant['application']['trustClass'] },
    grant: { status: grant.status as AccountAppGrant['grant']['status'], grantedAt: grant.grantedAt, expiresAt: grant.expiresAt, revokedAt: grant.revokedAt },
    admitted, reason, ...(typeof item.launchUrl === 'string' ? { launchUrl: item.launchUrl } : {}) });
  }
  if (new Set(grants.map(row => row.application.id.toLowerCase())).size !== grants.length ||
      (value.nextCursor !== null && (grants.length !== 25 || grants.at(-1)?.application.id !== value.nextCursor))) return null;
  return { grants, nextCursor: value.nextCursor };
}
export function accountApplicationAccessPath(after: unknown): string | null {
  if (after === undefined) return '/v1/account/application-access';
  return uuid(after) ? `/v1/account/application-access?after=${encodeURIComponent(after.toLowerCase())}` : null;
}
