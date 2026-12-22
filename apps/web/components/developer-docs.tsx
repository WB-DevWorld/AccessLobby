import type { ReactNode } from 'react';
import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { PublicShell } from '@/components/public-shell';
import { developerPages } from '@/lib/developer-docs';
import { getLegalLinks } from '@/lib/legal-links';

export async function DeveloperPage({ current, title, lede, children }: { current: typeof developerPages[number]['href']; title: string; lede: ReactNode; children: ReactNode }) {
  const legal = await getLegalLinks();
  return <PublicShell legal={legal}><article className="reading-page developer-page">
    <p className="eyebrow">Developers</p><h1>{title}</h1><p className="reading-lede">{lede}</p>
    <nav className="developer-nav" aria-label="Developer documentation">{developerPages.map(page =>
      <Link key={page.href} href={page.href} aria-current={page.href === current ? 'page' : undefined}>{page.label}</Link>)}</nav>
    {children}
  </article></PublicShell>;
}

/** Long lines scroll inside the box, which therefore takes keyboard focus. */
export function Code({ label, children }: { label: string; children: string }) {
  return <pre className="developer-code" tabIndex={0} role="region" aria-label={label}><code>{children}</code></pre>;
}
