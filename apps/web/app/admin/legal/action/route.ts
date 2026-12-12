import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleLegalLinksUpdate } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleLegalLinksUpdate(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
