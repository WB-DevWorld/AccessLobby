import { handleAppDisconnect } from '@/lib/account-connections';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleAppDisconnect(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi });
}
