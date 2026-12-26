import { handleTestApplicationChange } from '@/lib/test-applications';
import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleTestApplicationChange(request, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
