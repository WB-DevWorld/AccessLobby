import { handleApplicationChange } from '@/lib/application-changes';
import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleApplicationChange(request, origin(), (await params).id,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
