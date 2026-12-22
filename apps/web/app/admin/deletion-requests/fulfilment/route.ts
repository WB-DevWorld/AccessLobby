import { getAdminContext } from '@/lib/admin';
import { handleDeletionFulfilment } from '@/lib/admin-deletion-requests';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleDeletionFulfilment(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
