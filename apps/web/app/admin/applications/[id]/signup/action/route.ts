import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleOperatorSignupChange } from '@/lib/application-signup';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleOperatorSignupChange(request, origin(), (await params).id, { getAccess: getAdminContext, api: identityApi });
}
