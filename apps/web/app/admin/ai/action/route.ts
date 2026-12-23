import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleAiChange } from '@/lib/platform-ai';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleAiChange(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
