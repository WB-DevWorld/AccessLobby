import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleLeavingAction } from '@/lib/organization-leaving';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleLeavingAction(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
