import { adminUuid } from './admin-model';
import { capabilities, capabilityLabels, sourceLabels, type Capability, type Load } from './company-access';
import type { CurrentIdentityResult } from './current-identity-model';
import { loadMemberNames } from './member-names';
import { exportFailurePage } from './export-failure';

/** RPT-001: who has access across an organization, for its owners and administrators.
 * The page and its CSV come from one read, checked against its contract; nothing unexpected reads as "nobody". */
export const accessReportContract = 'accesslobby.organization-access-report.v0.1';
export const accessReportRowLimit = 5000;
export const accessReportFilename = 'accesslobby-organization-access.csv';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 120): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const isCapability = (value: unknown): value is Capability => typeof value === 'string' && (capabilities as readonly string[]).includes(value);
const roles = ['owner', 'administrator', 'member'] as const;
const sources = ['direct', 'group', 'delegated'] as const;

export type AccessReportRow = { installationId: string; applicationName: string; personId: string; role: typeof roles[number]; job: string | null;
  participant: { kind: 'guest' | 'supplier'; supplierName: string | null; endsAt: string } | null; capability: Capability;
  sourceKind: typeof sources[number]; groupName?: string; expiresAt: string };
export type AccessReport = { organizationId: string; organizationName: string; generatedAt: string; truncated: boolean;
  apps: { installationId: string; applicationName: string; people: number }[]; rows: AccessReportRow[] };

export function parseAccessReport(value: unknown, organizationId: string): AccessReport | null {
  if (!record(value) || value.contract !== accessReportContract || value.organizationId !== organizationId.toLowerCase() ||
      typeof value.organizationName !== 'string' || value.organizationName.length > 200 || !instant(value.generatedAt) || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.apps) || value.apps.length > 500 || !Array.isArray(value.rows) || value.rows.length > accessReportRowLimit) return null;
  const apps: AccessReport['apps'] = [];
  for (const app of value.apps) {
    if (!record(app) || !adminUuid(app.installationId) || !text(app.applicationName, 200) || !Number.isInteger(app.people) || (app.people as number) < 0) return null;
    apps.push({ installationId: app.installationId.toLowerCase(), applicationName: app.applicationName, people: app.people as number });
  }
  const known = new Set(apps.map(app => app.installationId));
  const rows: AccessReportRow[] = [];
  for (const row of value.rows) {
    if (!record(row) || !adminUuid(row.installationId) || !known.has(row.installationId.toLowerCase()) || !text(row.applicationName, 200) ||
        !adminUuid(row.personId) || !roles.includes(row.role as never) || !(row.job === null || text(row.job, 60)) || !isCapability(row.capability) ||
        !sources.includes(row.sourceKind as never) || (row.groupName !== undefined && !text(row.groupName, 70)) || !instant(row.expiresAt)) return null;
    const p = row.participant;
    if (!(p === null || (record(p) && (p.kind === 'guest' || p.kind === 'supplier') && (p.supplierName === null || text(p.supplierName, 100)) && instant(p.endsAt)))) return null;
    rows.push({ installationId: row.installationId.toLowerCase(), applicationName: row.applicationName, personId: row.personId.toLowerCase(),
      role: row.role as AccessReportRow['role'], job: row.job as string | null,
      participant: p ? { kind: p.kind as 'guest' | 'supplier', supplierName: p.supplierName as string | null, endsAt: p.endsAt as string } : null,
      capability: row.capability, sourceKind: row.sourceKind as AccessReportRow['sourceKind'],
      ...(typeof row.groupName === 'string' ? { groupName: row.groupName } : {}), expiresAt: row.expiresAt });
  }
  return { organizationId: value.organizationId as string, organizationName: value.organizationName, generatedAt: value.generatedAt,
    truncated: value.truncated, apps, rows };
}

type Fetcher = (path: string) => Promise<Response>;
export async function loadAccessReport(organizationId: string, fetcher: Fetcher): Promise<Load<AccessReport>> {
  try {
    const response = await fetcher(`/v1/organizations/${organizationId.toLowerCase()}/access-report`);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 404 || response.status === 403) return { state: 'not-found' };
    if (response.status !== 200) return { state: 'unavailable' };
    const data = parseAccessReport(await response.json(), organizationId);
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch (error) {
    return error instanceof Error && error.message === 'signed_out' ? { state: 'signed-out' } : { state: 'unavailable' };
  }
}

const cell = (value: string | null | undefined) => {
  const plain = value ?? '';
  // A cell a spreadsheet could read as a formula starts with a quote mark, so it is shown, never run.
  const safe = /^[=+\-@\t\r]/.test(plain) ? `'${plain}` : plain;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const reportSourceLabel = (row: AccessReportRow) =>
  row.sourceKind === 'group' && row.groupName ? `${sourceLabels.group}: ${row.groupName}` : sourceLabels[row.sourceKind];

export function accessReportCsv(report: AccessReport, names: ReadonlyMap<string, string> = new Map()): string {
  const head = ['App', 'Name', 'AccessLobby ID', 'Role', 'Job', 'Guest or supplier', 'Supplier', 'Guest or supplier until', 'Access', 'Why', 'Until'];
  const lines = report.rows.map(row => [row.applicationName, names.get(row.personId) ?? null, row.personId, row.role, row.job, row.participant?.kind ?? null,
    row.participant?.supplierName ?? null, row.participant?.endsAt ?? null, capabilityLabels[row.capability], reportSourceLabel(row), row.expiresAt].map(cell).join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
type ExportDependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: Fetcher };
/** GET /organizations/[id]/apps/report/export: the same report as a CSV file, or a readable page saying why not. */
export async function handleAccessReportExport(request: Request, organizationId: string, dependencies: ExportDependencies): Promise<Response> {
  const page = adminUuid(organizationId) ? `/organizations/${organizationId.toLowerCase()}/apps/report` : '/organizations';
  const back = { href: page, label: 'Return to the access report', returnTo: page };
  const failure = (status: number, code: string) => exportFailurePage(status, code, back, headers);
  if (request.method !== 'GET') return failure(405, 'method_not_allowed');
  if (!adminUuid(organizationId)) return failure(404, 'organization_not_found');
  if (new URL(request.url).search) return failure(400, 'invalid_access_report_query');
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return failure(503, 'access_report_unavailable'); }
  if (identity.state === 'signed-out') return failure(401, 'unauthorized');
  if (identity.state === 'restricted') return failure(403, 'account_access_denied');
  if (identity.state !== 'ready' || identity.person.status !== 'active') return failure(503, 'access_report_unavailable');
  const report = await loadAccessReport(organizationId, dependencies.api);
  if (report.state === 'signed-out') return failure(401, 'unauthorized');
  if (report.state === 'not-found') return failure(404, 'organization_not_found');
  if (report.state !== 'ready') return failure(503, 'access_report_unavailable');
  // NAM-001: the names people chose to show here. Without them the file still says who, by ID.
  const names = new Map((await loadMemberNames(organizationId, [...new Set(report.data.rows.map(row => row.personId))], dependencies.api))
    .map(item => [item.personId, item.name]));
  return new Response(accessReportCsv(report.data, names), { headers: { ...headers, 'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${accessReportFilename}"`, 'x-accesslobby-export-count': String(report.data.rows.length),
    'x-accesslobby-export-truncated': String(report.data.truncated) } });
}
