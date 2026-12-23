import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleInvitationReport } from '@/lib/invitation-links';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleInvitationReport(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
