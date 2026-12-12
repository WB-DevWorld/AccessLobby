import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleRoleChange } from '@/lib/platform-governance-action';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleRoleChange(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
