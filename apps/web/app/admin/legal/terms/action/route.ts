import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleTermsPublication } from '@/lib/terms-acceptance';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleTermsPublication(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
