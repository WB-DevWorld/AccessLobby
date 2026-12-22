import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleOrganizationContactAction } from '@/lib/organization-contacts';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleOrganizationContactAction(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
