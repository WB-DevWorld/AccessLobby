import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { StatusBadge } from '@/components/ui';
import { productFamilies, productStateLabel, type ProductState } from '@/lib/products';

const tones = { available: 'success', partial: 'warning', planned: 'neutral' } as const;

export function ProductStateBadge({ state }: { state: ProductState }) {
  return <StatusBadge tone={tones[state]}>{productStateLabel[state]}</StatusBadge>;
}

/** Every family with its real state. Each name leads to what works now and what does not. */
export function ProductFamilyList({ headingLevel: Heading = 'h3' }: { headingLevel?: 'h2' | 'h3' }) {
  return <ul className="product-list">{productFamilies.map(family => <li key={family.slug}>
    <Heading><Link href={`/products#${family.slug}`}>{family.name}</Link></Heading>
    <p>{family.summary}</p>
    <ProductStateBadge state={family.state} />
  </li>)}</ul>;
}
