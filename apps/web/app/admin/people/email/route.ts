import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handlePersonEmailLookup } from '@/lib/person-email-action';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handlePersonEmailLookup(request, origin(), { getAccess: getAdminContext, api: identityApi });
}
