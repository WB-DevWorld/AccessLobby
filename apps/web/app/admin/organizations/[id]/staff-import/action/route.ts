import { getAdminContext } from '@/lib/admin';
import { identityApi } from '@/lib/current-identity';
import { origin } from '@/lib/oidc';
import { handleAdminStaffImport } from '@/lib/staff-import';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAdminStaffImport(request, origin(), (await context.params).id, { getAccess: getAdminContext, api: identityApi });
}
