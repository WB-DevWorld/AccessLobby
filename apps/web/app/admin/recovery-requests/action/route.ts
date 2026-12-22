import { getAdminContext } from '@/lib/admin';
import { handleRecoveryDecision } from '@/lib/admin-recovery-requests';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleRecoveryDecision(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
