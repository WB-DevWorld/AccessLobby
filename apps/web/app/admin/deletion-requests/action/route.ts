import { getAdminContext } from '@/lib/admin';
import { handleDeletionDecision } from '@/lib/admin-deletion-requests';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleDeletionDecision(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
