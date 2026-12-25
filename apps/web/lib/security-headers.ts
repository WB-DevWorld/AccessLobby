/**
 * Browser security headers. Pure helpers shared by next.config.ts (fixed
 * headers known at build time) and proxy.ts (per-request CSP nonce and HSTS,
 * which depend on runtime configuration).
 */
export type HeaderPair = { key: string; value: string };

/** Fixed headers for every response, including static files and route handlers. */
export const staticSecurityHeaders: readonly HeaderPair[] = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()' },
];

/** Sign-in, callback and sign-out URLs can carry one-time protocol values. */
export const authReferrerPolicy: HeaderPair = { key: 'Referrer-Policy', value: 'no-referrer' };

/** The neutral offline page is a static document with one inline style block and no script. */
export const offlinePageContentSecurityPolicy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Paths the proxy leaves alone: hashed build output and public files that are not rendered documents. */
export const proxyExcludedPrefixes = ['/_next/static/', '/_next/image', '/icons/'] as const;
export const proxyExcludedPaths = ['/favicon.ico', '/sw.js', '/offline.html', '/manifest.webmanifest', '/robots.txt'] as const;

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64');
}

function issuerOrigin(issuer: string | undefined): string | null {
  if (!issuer) return null;
  try {
    const url = new URL(issuer);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch { return null; }
}

/**
 * Nonce-based policy for rendered documents. Next.js reads the nonce from the
 * request's Content-Security-Policy header and applies it to its framework,
 * page and streaming scripts. 'strict-dynamic' lets those trusted scripts load
 * their own chunks. Sign-in and sign-out forms are redirected to the issuer,
 * so form-action also names the configured issuer origin.
 */
export function contentSecurityPolicy({ nonce, issuer, https, development = false }: {
  nonce: string; issuer?: string; https: boolean; development?: boolean;
}): string {
  if (!/^[A-Za-z0-9+/]{16,64}={0,2}$/.test(nonce)) throw new Error('Invalid CSP nonce');
  const formTargets = ["'self'"];
  const issuerSource = issuerOrigin(issuer);
  if (issuerSource) formTargets.push(issuerSource);
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    // Development tooling injects unnonced styles; production styles are files or Next.js nonced tags.
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${formTargets.join(' ')}`,
    "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}

/** For the files proxy.ts leaves alone (proxyHandlesPath). A fixed header is safe
 * here: browsers ignore it over plain HTTP, so local development is unaffected. */
export const staticFileTransportSecurity: HeaderPair = { key: 'Strict-Transport-Security', value: 'max-age=31536000' };

/** HSTS only when the configured public origin is HTTPS. Browsers ignore it over HTTP anyway. */
export function strictTransportSecurity(webBaseUrl: string | undefined): string | null {
  if (!webBaseUrl) return null;
  try { return new URL(webBaseUrl).protocol === 'https:' ? 'max-age=31536000' : null; } catch { return null; }
}

export function proxyHandlesPath(pathname: string): boolean {
  return !proxyExcludedPrefixes.some(prefix => pathname.startsWith(prefix)) &&
    !(proxyExcludedPaths as readonly string[]).includes(pathname);
}
