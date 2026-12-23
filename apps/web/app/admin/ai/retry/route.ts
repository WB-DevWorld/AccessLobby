import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleAiRetry } from '@/lib/platform-ai';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleAiRetry(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
