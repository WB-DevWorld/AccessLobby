import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleMoveDecision } from '@/lib/application-moves';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleMoveDecision(request, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
