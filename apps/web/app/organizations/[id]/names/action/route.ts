import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleMemberNameAction } from '@/lib/member-names';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleMemberNameAction(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
