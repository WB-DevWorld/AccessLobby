import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleOrganizationProfileAction } from '@/lib/organization-profile';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleOrganizationProfileAction(request, origin(), (await context.params).id,
    { getIdentity: getCurrentIdentity, api: identityApi });
}
