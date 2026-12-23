import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleSharingAction } from '@/lib/sharing-permission-action';
import { outsideAppsEnabled } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  if (!outsideAppsEnabled()) return new Response(null, { status: 404 });
  return handleSharingAction(request, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
