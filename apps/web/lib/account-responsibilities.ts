/** What the signed-in person looks after in AccessLobby. Read only; it grants nothing. */
export const accountResponsibilitiesContract = 'accesslobby.account-responsibilities.v0.1';
export const accountResponsibilitiesPath = '/v1/account/responsibilities';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const name = (value: unknown): value is string => typeof value === 'string' && value.length >= 2 && value.length <= 120 &&
  !/[\x00-\x1f\x7f]/.test(value);
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value);

export const operatorRoleLabels: Readonly<Record<string, string>> = {
  support_reader: 'Console reader', application_reviewer: 'Application reviewer', identity_operator: 'Identity operator',
  application_operator: 'Application operator', platform_admin: 'Platform administrator', platform_owner: 'Platform owner',
};
export const responsibleAppStatus = { requested: 'Waiting for review or activation', active: 'Active', suspended: 'Suspended' } as const;

export type ResponsibleOrganization = { id: string; name: string; role: 'owner' | 'administrator'; soleOwner: boolean; applicationCount: number };
export type ResponsibleApplication = { id: string; name: string; status: keyof typeof responsibleAppStatus };
export type AccountResponsibilities = { truncated: boolean; organizations: ResponsibleOrganization[];
  applications: ResponsibleApplication[]; operatorRoles: string[] };

export function parseAccountResponsibilities(value: unknown): AccountResponsibilities | null {
  if (!record(value) || value.contract !== accountResponsibilitiesContract || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.organizations) || !Array.isArray(value.applications) || !Array.isArray(value.operatorRoles) ||
      value.organizations.length > 100 || value.applications.length > 100 ||
      !value.operatorRoles.every((role): role is string => typeof role === 'string' && Object.hasOwn(operatorRoleLabels, role))) return null;
  const organizations: ResponsibleOrganization[] = [], applications: ResponsibleApplication[] = [];
  for (const item of value.organizations) {
    if (!record(item) || !uuid(item.id) || !name(item.name) || !oneOf(['owner', 'administrator'] as const, item.role) ||
        typeof item.soleOwner !== 'boolean' || (item.soleOwner && item.role !== 'owner') ||
        typeof item.applicationCount !== 'number' || !Number.isSafeInteger(item.applicationCount) || item.applicationCount < 0) return null;
    organizations.push({ id: item.id, name: item.name, role: item.role, soleOwner: item.soleOwner, applicationCount: item.applicationCount });
  }
  for (const item of value.applications) {
    if (!record(item) || !uuid(item.id) || !name(item.name) || !oneOf(['requested', 'active', 'suspended'] as const, item.status)) return null;
    applications.push({ id: item.id, name: item.name, status: item.status });
  }
  return { truncated: value.truncated, organizations, applications, operatorRoles: value.operatorRoles };
}
