import { serverErrorState } from '@/lib/server-errors';

export const dynamic = 'force-dynamic';

/** Read by the scheduled uptime check. Coarse on purpose: no counts or causes. */
export function GET() {
  const state = serverErrorState();
  return Response.json({ status: state, checks: { serverErrors: state } }, { headers: { 'cache-control': 'no-store' } });
}
