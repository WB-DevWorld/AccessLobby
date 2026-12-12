import { publishedApplicationLogo } from '@/lib/application-logo';

export const dynamic = 'force-dynamic';
export async function GET(_request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  return publishedApplicationLogo((await params).clientId);
}
