import { getAdminContext } from '@/lib/admin';
import { handleReportDecision } from '@/lib/admin-invitation-reports';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleReportDecision(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
