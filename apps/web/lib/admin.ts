import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { adminRecordMissing, type AdminRecordMissing } from '@/lib/admin-model';
import { rememberPersonNames } from '@/lib/person-names';
import { operatorAccessContext, type AdminContext } from '@/lib/operator-step-up';
export type { AdminContext } from '@/lib/operator-step-up';

// Every page and action calls this independently. No layout, cookie or token-role
// cache can preserve administrative access after its database grant is revoked.
export async function getAdminContext(): Promise<AdminContext> {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return { state: identity.state === 'signed-out' ? 'signed-out' : identity.state === 'restricted' ? 'forbidden' : 'unavailable' };
  try {
    const response = await identityApi('/v1/admin/access');
    return await operatorAccessContext(identity.person.id, response);
  } catch { return { state: 'unavailable' }; }
}

/** NAM-002: an operator answer brings the names of the people in it. Kept for this page, whoever parses the rest. */
export async function adminApi(path: string): Promise<Response> {
  const response = await identityApi(path);
  if (response.ok) rememberPersonNames(await response.clone().json().catch(() => null));
  return response;
}

export async function getAdminData<T>(path: string, parse: (value: unknown) => T | null): Promise<T | null> {
  if (!path.startsWith('/v1/admin/')) return null;
  try {
    const response = await adminApi(path);
    return response.ok ? parse(await response.json()) : null;
  } catch { return null; }
}

/** Like getAdminData for one record, but keeps why it is missing: an outage must
 * not read as a deleted record, nor a refusal as an outage. */
export async function getAdminRecord<T>(path: string, parse: (value: unknown) => T | null): Promise<{ data: T | null; missing: AdminRecordMissing }> {
  if (!path.startsWith('/v1/admin/')) return { data: null, missing: 'unavailable' };
  try {
    const response = await adminApi(path);
    if (response.ok) return { data: parse(await response.json()), missing: 'unavailable' };
    return { data: null, missing: adminRecordMissing(response.status) };
  } catch { return { data: null, missing: 'unavailable' }; }
}
