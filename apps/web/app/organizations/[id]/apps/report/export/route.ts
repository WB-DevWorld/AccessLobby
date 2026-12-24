import { handleAccessReportExport } from '@/lib/access-report';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handleAccessReportExport(request, id, { getIdentity: getCurrentIdentity, api: path => identityApi(path) });
}
