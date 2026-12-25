import { identityApi } from './current-identity';
import { accountTermsPath, parseAccountTerms, type AccountTerms } from './terms-acceptance';

export async function readAccountTerms(): Promise<AccountTerms | null> {
  try {
    const response = await identityApi(accountTermsPath);
    return response.status === 200 ? parseAccountTerms(await response.json()) : null;
  } catch { return null; }
}
