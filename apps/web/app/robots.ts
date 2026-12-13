import type { MetadataRoute } from 'next';
import { connection } from 'next/server';
import { publicBaseUrl, searchIndexingAllowed } from '@/lib/search-indexing';

export default async function robots(): Promise<MetadataRoute.Robots> {
  // Read at request time: one image runs on staging and production.
  await connection();
  if (!searchIndexingAllowed()) return { rules: { userAgent: '*', disallow: '/' } };
  const base = publicBaseUrl();
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/auth/', '/admin/', '/sign-out'] },
    ...(base ? { sitemap: new URL('/sitemap.xml', base).toString() } : {}),
  };
}
