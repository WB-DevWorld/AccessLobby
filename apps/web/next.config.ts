import type { NextConfig } from 'next';
import { authReferrerPolicy, offlinePageContentSecurityPolicy, staticSecurityHeaders } from './lib/security-headers';

const noStore = { key: 'Cache-Control', value: 'private, no-store, max-age=0' };
const config: NextConfig = {
  output: 'standalone',
  // Fixed headers only. headers() is evaluated at build time, so the CSP nonce
  // and the HTTPS-only HSTS header are added per request by proxy.ts instead.
  async headers() {
    return [
      { source: '/:path*', headers: [...staticSecurityHeaders] },
      // Later rules override the same key for these paths.
      { source: '/auth/:path*', headers: [authReferrerPolicy] },
      { source: '/offline.html', headers: [{ key: 'Content-Security-Policy', value: offlinePageContentSecurityPolicy }] },
      ...['/auth/:path*', '/account', '/identity', '/contexts/:path*', '/organizations/:path*',
        '/apps/:path*', '/admin/:path*', '/security/:path*', '/invitations/:path*', '/recovery', '/verify-email', '/sign-out'].map(source => ({ source, headers: [noStore] })),
    ];
  },
};
export default config;
