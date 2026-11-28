import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleInvitationResponse } from '@/lib/invitation-links';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleInvitationResponse(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
