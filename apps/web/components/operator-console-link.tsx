import Link from 'next/link';
import { identityApi } from '@/lib/current-identity';

/** A render-local navigation hint; API and console routes enforce authority anew. */
export async function operatorNavigationVisible(): Promise<boolean> {
  try {
    const response = await identityApi('/v1/admin/access');
    if (response.status === 403) {
      const denied = await response.json();
      if (denied?.error === 'operator_step_up_required') {
        return true;
      }
      return false;
    }
    if (!response.ok) return false;
    const body = await response.json();
    if (body?.contract !== 'accesslobby.admin.v0.1' || body?.capabilities?.read !== true ||
        !Array.isArray(body.roles) || !body.roles.some((role: unknown) => ['support_reader', 'application_reviewer', 'identity_operator', 'application_operator'].includes(String(role)))) return false;
    return true;
  } catch { return false; }
}

export async function OperatorConsoleLink({ active, visibility }: { active: boolean; visibility: Promise<boolean> }) {
  if (!await visibility) return null;
  return <Link href="/admin" prefetch={false} aria-current={active ? 'page' : undefined}>Operator console</Link>;
}
