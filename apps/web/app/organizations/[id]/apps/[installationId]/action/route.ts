import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleInstallationAccessAction } from '@/lib/company-access';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string; installationId: string }> }) {
  const { id, installationId } = await params;
  return handleInstallationAccessAction(request, origin(), id, installationId,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
