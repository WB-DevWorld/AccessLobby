import type { NextConfig } from 'next';
import { authReferrerPolicy, offlinePageContentSecurityPolicy, proxyExcludedPaths, proxyExcludedPrefixes,
  staticFileTransportSecurity, staticSecurityHeaders } from './lib/security-headers';

const noStore = { key: 'Cache-Control', value: 'private, no-store, max-age=0' };
const textFileTypes = {
  '/robots.txt': 'text/plain; charset=utf-8',
  '/sitemap.xml': 'application/xml; charset=utf-8',
  '/icons/accesslobby-mark.svg': 'image/svg+xml; charset=utf-8',
};
const config: NextConfig = {
  output: 'standalone',
  // No page resizes pictures on the server, so the public resizing address stays off.
  images: { unoptimized: true },
  // Fixed headers only. headers() is evaluated at build time, so the CSP nonce
  // and the HTTPS-only HSTS header are added per request by proxy.ts instead.
  async headers() {
    return [
      { source: '/:path*', headers: [...staticSecurityHeaders] },
      // Later rules override the same key for these paths.
      { source: '/auth/:path*', headers: [authReferrerPolicy] },
      { source: '/offline.html', headers: [{ key: 'Content-Security-Policy', value: offlinePageContentSecurityPolicy }] },
      // Documents get this header from proxy.ts, which does not run for these files.
      ...[...proxyExcludedPrefixes.map(prefix => `${prefix.replace(/\/$/, '')}/:path*`), ...proxyExcludedPaths]
        .map(source => ({ source, headers: [staticFileTransportSecurity] })),
      // Next.js names no encoding for these text files (ASVS V4.1.1).
      ...Object.entries(textFileTypes).map(([source, value]) => ({ source, headers: [{ key: 'Content-Type', value }] })),
      // Icons are public and change only with a release; a day of browser caching saves a
      // round trip on every page. offline.html keeps the default so the worker always refreshes it.
      { source: '/icons/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] },
      ...['/auth/:path*', '/account', '/identity', '/contexts/:path*', '/organizations/:path*',
        '/apps/:path*', '/admin/:path*', '/security/:path*', '/invitations/:path*', '/recovery', '/verify-email', '/sign-out'].map(source => ({ source, headers: [noStore] })),
    ];
  },
};
export default config;
