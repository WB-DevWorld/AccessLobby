import type { CurrentIdentityResult } from './current-identity-model';
import { exportFailurePage } from './export-failure';

export const accountExportFilename = 'accesslobby-my-data.json';
export const accountExportContract = 'accesslobby.account-export.v0.1';
/** Far above a real export (each list is capped at 1000 rows); stops an unbounded upstream body. */
const maxExportBytes = 8 * 1024 * 1024;
const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const back = { href: '/identity#your-data', label: 'Return to your identity', returnTo: '/identity' };

export interface AccountExportDependencies {
  getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string) => Promise<Response>;
}

async function boundedText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > maxExportBytes) return null;
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxExportBytes) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

/** GET /identity/export: the person's "Download my data" file, or a readable page saying why not. */
export async function handleAccountExport(request: Request, dependencies: AccountExportDependencies): Promise<Response> {
  const failure = (status: number, code: string) => exportFailurePage(status, code, back, headers);
  if (request.method !== 'GET') return failure(405, 'method_not_allowed');
  if (new URL(request.url).search) return failure(400, 'invalid_account_export_query');
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return failure(503, 'account_export_unavailable'); }
  if (identity.state === 'signed-out') return failure(401, 'unauthorized');
  if (identity.state === 'restricted') return failure(403, 'account_access_denied');
  if (identity.state !== 'ready' || identity.person.status !== 'active') return failure(503, 'account_export_unavailable');
  try {
    const response = await dependencies.api('/v1/account/export');
    if (response.status === 401) return failure(401, 'unauthorized');
    if (response.status === 403) return failure(403, 'account_access_denied');
    if (response.status === 429) return failure(429, 'account_export_busy');
    if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return failure(502, 'account_export_unavailable');
    const text = await boundedText(response);
    if (text === null) return failure(502, 'account_export_unavailable');
    let body: { contract?: unknown; person?: { id?: unknown } };
    try { body = JSON.parse(text); } catch { return failure(502, 'account_export_unavailable'); }
    if (body?.contract !== accountExportContract || body.person?.id !== identity.person.id) return failure(502, 'account_export_unavailable');
    return new Response(JSON.stringify(body, null, 2), { headers: { ...headers, 'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${accountExportFilename}"` } });
  } catch { return failure(503, 'account_export_unavailable'); }
}
