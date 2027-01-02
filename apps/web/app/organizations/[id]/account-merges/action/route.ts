import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleOrganizationMergeAction } from '@/lib/organization-account-merges';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleOrganizationMergeAction(request, origin(), (await params).id, { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
