import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleOrganizationChoice } from '@/lib/organization-choice-action';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleOrganizationChoice(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi });
}
