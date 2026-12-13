import type { MetadataRoute } from 'next';
import { connection } from 'next/server';
import { publicBaseUrl, publicIndexablePaths, searchIndexingAllowed } from '@/lib/search-indexing';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const base = publicBaseUrl();
  if (!searchIndexingAllowed() || !base) return [];
  return publicIndexablePaths.map(path => ({ url: new URL(path, base).toString() }));
}
