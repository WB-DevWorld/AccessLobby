import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import type { ReactNode } from 'react';
import { BrandMark, SkipLink } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { legalLinkDefaults, legalRedirectPath, type LegalDocument, type LegalLinks } from '@/lib/legal-link-defaults';
import { statusPageUrl } from '@/lib/status-page';

/** With configured links (read server-side) link straight to the hosted page;
 * otherwise use the stable redirect addresses, which resolve the same setting. */
export function LegalLink({ document, legal }: { document: LegalDocument; legal?: LegalLinks }) {
  return legal ? <a href={legal[document].url} rel="noopener noreferrer">{legal[document].anchorText}</a>
    : <a href={legalRedirectPath[document]}>{legalLinkDefaults[document].anchorText}</a>;
}

/** The operator-set support contact. An email address is shown in full so it
 * can be copied; with none set, say where else help comes from. */
export function SupportContact({ legal, fallback, lowercase = false }: { legal?: LegalLinks; fallback: ReactNode; lowercase?: boolean }) {
  const support = legal?.support;
  if (!support) return <>{fallback}</>;
  const address = support.url.startsWith('mailto:') ? support.url.slice('mailto:'.length) : null;
  return address ? <>{lowercase ? 'email' : 'Email'} <a className="text-link inline-text-link" href={support.url}>{address}</a></>
    : <a className="text-link inline-text-link" href={support.url} rel="noopener noreferrer">{support.anchorText}</a>;
}

export function PublicShell({ children, action, legal }: { children: ReactNode; action?: ReactNode; legal?: LegalLinks }) {
  return <div className="public-page">
    <SkipLink />
    <header className="public-header">
      <Link href="/" aria-label="AccessLobby home"><BrandMark /></Link>
      <nav className="public-header-actions" aria-label="Website navigation">
        <Link className="public-help-link" href="/business">For businesses</Link>
        <Link className="public-help-link" href="/#how-it-works">How it works</Link>
        <Link className="public-help-link" href="/help">Help</Link>
        <ThemeToggle />{action ?? <a className="button button-primary button-compact" href="/auth/login">Sign in</a>}
      </nav>
    </header>
    <main className="public-main" id="main-content">{children}</main>
    <footer className="public-footer"><BrandMark /><span>One identity. Clear choices.</span>
      <nav aria-label="Footer"><Link href="/business">For businesses</Link><Link href="/products">Products</Link><Link href="/directory">Directory</Link><Link href="/developers">Developers</Link><LegalLink document="privacy" legal={legal} /><LegalLink document="terms" legal={legal} /><Link href="/privacy">Privacy information</Link><Link href="/trust">Privacy and trust</Link><Link href="/help#display">Display and data use</Link><Link href="/help#access">Getting access</Link><Link href="/help#support">Support</Link><a href={statusPageUrl}>Service status</a></nav>
    </footer>
  </div>;
}
