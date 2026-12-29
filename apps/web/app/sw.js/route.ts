import { currentBuildId } from '@/lib/build-id';
import { serviceWorkerSource } from '@/lib/pwa-worker';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(serviceWorkerSource(currentBuildId()), {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Service-Worker-Allowed': '/',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
