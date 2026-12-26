import { parseVisit } from '@/lib/page-speed';

export const dynamic = 'force-dynamic';
const answer = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });

/** SPD-001: passes one visit's three numbers on. The visitor's address, browser and cookies are not sent along. */
export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if ((site && site !== 'same-origin') || request.headers.get('content-type')?.split(';')[0] !== 'application/json' || Number(request.headers.get('content-length') ?? 0) > 500) return answer(400);
  let visit;
  try { const text = await request.text(); visit = text.length <= 500 ? parseVisit(JSON.parse(text)) : null; } catch { return answer(400); }
  if (!visit) return answer(400);
  const base = process.env.API_INTERNAL_URL;
  if (base) {
    try {
      await fetch(`${base}/v1/public/page-speed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(visit), redirect: 'error', signal: AbortSignal.timeout(2_000) });
    } catch { /* A lost figure never matters to the visitor. */ }
  }
  return answer(204);
}
