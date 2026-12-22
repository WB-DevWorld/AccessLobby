import { adminUuid } from '@/lib/admin-model';
import { personRolesPath } from '@/lib/person-roles';

export const dynamic = 'force-dynamic';
/** Turns the ID typed on the operator list into that person's roles page. It
 * looks nothing up, so it needs no session; the page checks access. */
export function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('personId')?.trim().toLowerCase();
  return new Response(null, { status: 303, headers: { 'cache-control': 'private, no-store, max-age=0',
    location: adminUuid(id) ? personRolesPath(id, null, true) : '/admin/operators?notice=invalid_person_id' } });
}
