import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleOrganizationUnitAction } from '@/lib/organization-units';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleOrganizationUnitAction(request, origin(), (await params).id,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
