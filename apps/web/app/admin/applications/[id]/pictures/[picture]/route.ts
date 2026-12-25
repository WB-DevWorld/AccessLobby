import { privatePicture } from '@/lib/application-pictures';
import { identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; picture: string }> }) {
  const { id, picture } = await params;
  return privatePicture('/v1/admin/applications', id, picture, identityApi);
}
