import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleCompanyAppsAction } from '@/lib/company-access';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleCompanyAppsAction(request, origin(), (await params).id,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
