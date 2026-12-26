import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleBillingChange } from '@/lib/billing';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleBillingChange(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
