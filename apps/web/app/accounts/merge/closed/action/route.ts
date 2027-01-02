import { accountMergePath, handleClosedAccountUndo } from '@/lib/account-merge';
import { readMergeView } from '@/lib/merge-view';
import { origin, secureCookie } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return handleClosedAccountUndo(request, origin(), { readView: readMergeView, secure: secureCookie(),
    api: (accessToken, body) => fetch(`${process.env.API_INTERNAL_URL}${accountMergePath}/closed/undo`, { method: 'POST', body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000) }) });
}
