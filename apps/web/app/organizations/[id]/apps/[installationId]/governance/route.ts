import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleGovernanceAction } from '@/lib/company-governance';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string; installationId: string }> }) {
  const { id, installationId } = await params;
  return handleGovernanceAction(request, origin(), id, installationId,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
