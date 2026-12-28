import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleOwnerRequestAction } from '@/lib/owner-requests';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleOwnerRequestAction(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
