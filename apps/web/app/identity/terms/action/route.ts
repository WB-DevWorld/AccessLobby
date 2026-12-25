import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleTermsAcceptance } from '@/lib/terms-acceptance';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleTermsAcceptance(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi });
}
