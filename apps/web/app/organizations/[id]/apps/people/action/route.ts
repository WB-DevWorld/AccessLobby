import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handlePeopleAction } from '@/lib/company-governance';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handlePeopleAction(request, origin(), id, { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
