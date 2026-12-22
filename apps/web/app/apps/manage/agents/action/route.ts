import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { handleMachineIdentityAction } from '@/lib/machine-identity-action';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleMachineIdentityAction(request, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
