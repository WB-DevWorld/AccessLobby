import { publishedPicture } from '@/lib/application-pictures';
import { signedInRead } from '@/lib/directory-session';

export const dynamic = 'force-dynamic';
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return publishedPicture((await params).id, signedInRead());
}
