import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { handleEntryRequestDecline } from '@/lib/entry-requests';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleEntryRequestDecline(request, origin(), (await params).id,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
