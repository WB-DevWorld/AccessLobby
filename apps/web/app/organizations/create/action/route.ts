import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleOrganizationCreateAction } from '@/lib/organization-profile';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleOrganizationCreateAction(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi });
}
