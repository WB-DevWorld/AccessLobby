import { handleAccountMergeAction } from '@/lib/account-merge';
import { readCompanyLinks } from '@/lib/company-sign-in';
import { getCurrentAccessToken, getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { readMergeView } from '@/lib/merge-view';
import { issuer, origin, seal, secureCookie } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleAccountMergeAction(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi, seal, readView: readMergeView, secure: secureCookie(),
    companySignIn: async () => { const links = await readCompanyLinks(issuer(), await getCurrentAccessToken()); return links && links.length > 0; } });
}
