import { handleFavouriteChange } from '@/lib/application-favourites';
import { getCurrentAccessToken, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleFavouriteChange(request, origin(), { hasSession: async () => !!await getCurrentAccessToken(), api: identityApi });
}
