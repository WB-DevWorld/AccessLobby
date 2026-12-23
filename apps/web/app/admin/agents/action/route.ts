import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { handleAdminMachineIdentityAction } from '@/lib/machine-identity-action';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleAdminMachineIdentityAction(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
