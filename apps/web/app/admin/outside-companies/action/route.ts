import { getAdminContext } from '@/lib/admin';
import { handleCompanyReview } from '@/lib/company-check-action';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { outsideAppsEnabled } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  if (!outsideAppsEnabled()) return new Response(null, { status: 404 });
  return handleCompanyReview(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
