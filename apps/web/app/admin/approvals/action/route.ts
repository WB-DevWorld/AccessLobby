import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleApprovalClose } from '@/lib/operator-approvals';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleApprovalClose(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
