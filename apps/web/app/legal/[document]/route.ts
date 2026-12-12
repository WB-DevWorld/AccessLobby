import { getLegalLinks, legalDocuments, type LegalDocument } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';

/** Stable addresses (/legal/privacy, /legal/terms) for the sign-in theme,
 * client error pages and peers. Redirect to the configured external page or,
 * until an operator sets one, the repository draft. */
export async function GET(_request: Request, { params }: { params: Promise<{ document: string }> }) {
  const { document } = await params;
  if (!(legalDocuments as readonly string[]).includes(document)) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const links = await getLegalLinks();
  return new Response(null, { status: 307, headers: { location: links[document as LegalDocument].url,
    'cache-control': 'public, max-age=60', 'referrer-policy': 'no-referrer' } });
}
