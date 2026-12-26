import { headers } from 'next/headers';
import { publicBaseUrl } from '@/lib/search-indexing';

/** Who runs this site and what it is, in the form search engines read. It says only what the page says. */
export function siteDescription(base: URL): object {
  const url = base.href, company = new URL('#company', base).href;
  return { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', '@id': company, name: 'BPA CETECH GLOBAL LTD', url, logo: new URL('/icons/icon-512.png', base).href,
      address: { '@type': 'PostalAddress', streetAddress: 'No. 1 Adjei Adjetey Street, Ashaley Botwe', addressLocality: 'Accra', addressCountry: 'GH' } },
    { '@type': 'WebSite', '@id': new URL('#site', base).href, name: 'AccessLobby', url, publisher: { '@id': company } },
    { '@type': 'WebApplication', name: 'AccessLobby', url, applicationCategory: 'SecurityApplication', operatingSystem: 'Any',
      description: 'One account for your apps. Businesses give each person the apps they need and end access in one place.', provider: { '@id': company } }] };
}

export async function StructuredData() {
  const base = publicBaseUrl();
  if (!base) return null;
  return <script type="application/ld+json" nonce={(await headers()).get('x-nonce') ?? undefined}
    dangerouslySetInnerHTML={{ __html: JSON.stringify(siteDescription(base)).replaceAll('<', '\\u003c') }} />;
}
