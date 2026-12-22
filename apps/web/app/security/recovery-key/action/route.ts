import { handleRecoveryKeyAction } from '@/lib/account-recovery';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin, seal, secureCookie } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleRecoveryKeyAction(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi, seal, secure: secureCookie() });
}
