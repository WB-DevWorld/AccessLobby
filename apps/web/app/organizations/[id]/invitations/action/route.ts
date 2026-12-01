import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleOrganizationInvitationAction } from '@/lib/organization-invitation-action';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleOrganizationInvitationAction(request, origin(), (await context.params).id,
    { getIdentity: getCurrentIdentity, api: identityApi });
}
