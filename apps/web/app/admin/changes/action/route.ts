import { getAdminContext } from '@/lib/admin';
import { handleChangeReview } from '@/lib/application-changes';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleChangeReview(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
