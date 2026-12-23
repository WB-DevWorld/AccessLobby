import { handleApplicationGroupChange } from '@/lib/application-groups';
import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleApplicationGroupChange(request, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
