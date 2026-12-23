import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleStaffImportAction } from '@/lib/staff-import';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleStaffImportAction(request, origin(), (await context.params).id, { getIdentity: getCurrentIdentity, api: identityApi });
}
