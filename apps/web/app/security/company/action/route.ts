import { disconnectCompany, handleCompanyDisconnect } from '@/lib/company-sign-in';
import { getCurrentAccessToken, getCurrentIdentity } from '@/lib/current-identity';
import { issuer, origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleCompanyDisconnect(request, origin(), { getIdentity: getCurrentIdentity,
    disconnect: async slug => disconnectCompany(issuer(), await getCurrentAccessToken(), slug) });
}
