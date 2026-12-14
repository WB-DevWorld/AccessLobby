import { endOtherSignInServiceSessions, handleOtherDevicesSignOut } from '@/lib/account-devices';
import { getCurrentAccessToken, getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { issuer, origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleOtherDevicesSignOut(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi,
    endOtherSignIns: async () => endOtherSignInServiceSessions(issuer(), await getCurrentAccessToken()) });
}
