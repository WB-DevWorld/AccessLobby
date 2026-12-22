import { handleWorkAppAction } from '@/lib/organization-sharing-action';
import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { outsideAppsEnabled } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!outsideAppsEnabled()) return new Response(null, { status: 404 });
  return handleWorkAppAction(request, (await params).id, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
