import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleRegistrationChange } from '@/lib/platform-governance-action';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleRegistrationChange(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
