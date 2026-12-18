import { handleAccountDeletionAction } from '@/lib/account-deletion';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleAccountDeletionAction(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi });
}
