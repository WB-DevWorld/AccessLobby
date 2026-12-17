import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { handleAccountExport } from '@/lib/account-export';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  return handleAccountExport(request, { getIdentity: getCurrentIdentity, api: path => identityApi(path) });
}
