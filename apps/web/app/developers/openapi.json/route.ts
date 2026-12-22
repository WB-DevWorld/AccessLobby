import { publishedContract } from '@/lib/developer-docs';

export const dynamic = 'force-static';
export function GET() {
  // Public and without credentials, so browser-based API tools may read it too.
  return Response.json(publishedContract, { headers: { 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' } });
}
