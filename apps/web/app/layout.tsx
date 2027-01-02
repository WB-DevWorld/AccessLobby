import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import { currentBuildId } from '@/lib/build-id';
import { canonicalPath, publicBaseUrl, searchIndexingAllowed } from '@/lib/search-indexing';
import { PageSpeed } from '@/components/page-speed';
import { PwaLifecycle } from '@/components/pwa-lifecycle';
import { BrowsingPreferences } from '@/components/browsing-preferences';
import { PwaStatus } from '@/components/pwa-status';
import { SectionLinks } from '@/components/section-links';
import './tokens.css';
import './style.css';
import './alignment.css';
import './refinement.css';

const baseMetadata: Metadata = {
  title: {
    default: 'AccessLobby',
    template: '%s | AccessLobby',
  },
  description: 'One secure AccessLobby identity for supported apps, with clear account and sign-out controls.',
  applicationName: 'AccessLobby',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'AccessLobby', statusBarStyle: 'default' },
  icons: {
    icon: [
      { url: '/icons/accesslobby-mark.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

/** Private pages set their own noindex; public pages follow WEB_SEARCH_INDEXING. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const base = publicBaseUrl();
  const indexable = searchIndexingAllowed();
  const canonical = canonicalPath((await headers()).get('x-public-path'));
  return {
    ...baseMetadata,
    ...(base ? { metadataBase: base } : {}),
    robots: indexable ? { index: true, follow: true } : { index: false, follow: false },
    ...(base && canonical ? { alternates: { canonical } } : {}),
    // The picture and words people see when the address is shared in a chat.
    openGraph: { type: 'website', siteName: 'AccessLobby', locale: 'en_GB', ...(canonical ? { url: canonical } : {}),
      images: [{ url: '/icons/share.png', width: 1200, height: 630, alt: 'AccessLobby: one account for your apps' }] },
    twitter: { card: 'summary_large_image' },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4f7fb' },
    { media: '(prefers-color-scheme: dark)', color: '#08111f' },
  ],
};

export default async function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Every document is rendered per request so Next.js can apply the proxy's
  // fresh CSP nonce. A build-time page would carry scripts without a nonce.
  await connection();
  // The no-script rule is an inline style, so it carries the request's CSP nonce.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return <html lang="en"><body><noscript><div className="noscript-notice">Some account pages need JavaScript to finish loading. Turn it on and reload to use all account controls.</div><style nonce={nonce}>{'.skeleton-section, .skeleton-identity { display: none !important; }'}</style></noscript><BrowsingPreferences>{children}</BrowsingPreferences><SectionLinks /><PageSpeed /><div className="floating-notices"><PwaLifecycle build={currentBuildId()} /><PwaStatus /></div></body></html>;
}
