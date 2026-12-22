import { handleRecoveryRequestAction } from '@/lib/account-recovery';
import { origin, seal, secureCookie } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleRecoveryRequestAction(request, origin(), { seal, secure: secureCookie(),
    api: (path, body) => fetch(`${process.env.API_INTERNAL_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000) }) });
}
