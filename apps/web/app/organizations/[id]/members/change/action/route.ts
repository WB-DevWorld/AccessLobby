import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleMemberChangeAction } from '@/lib/member-changes';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleMemberChangeAction(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
