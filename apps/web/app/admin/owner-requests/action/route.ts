import { getAdminContext } from '@/lib/admin';
import { handleOwnerDecision } from '@/lib/admin-owner-requests';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleOwnerDecision(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
