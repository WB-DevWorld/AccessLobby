import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { handleEntryRequestWithdrawal } from '@/lib/entry-requests';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  return handleEntryRequestWithdrawal(request, origin(), (await params).clientId,
    { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
