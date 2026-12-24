import { handleAppServiceAnswer } from '@/lib/agent-permission-action';
import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleAppServiceAnswer(request, origin(), (await params).id, { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
