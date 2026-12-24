import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleOrganizationListingChange } from '@/lib/organization-listing';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleOrganizationListingChange(request, origin(), (await params).id, { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
