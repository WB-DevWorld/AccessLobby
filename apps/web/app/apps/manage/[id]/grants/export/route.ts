import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleApplicationGrantsExport } from '@/lib/application-grants';

export const dynamic = 'force-dynamic';
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleApplicationGrantsExport(request, (await context.params).id, { getIdentity: getCurrentIdentity, api: path => identityApi(path) });
}
