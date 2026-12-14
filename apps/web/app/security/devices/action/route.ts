import { handleOtherDevicesSignOut } from '@/lib/account-devices';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleOtherDevicesSignOut(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi });
}
