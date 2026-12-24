import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { ProductStateBadge } from '@/components/product-families';
import { PublicShell } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { productFamilies } from '@/lib/products';

export const metadata = { title: 'Products', description: 'The seven AccessLobby product families: what you can use today and what is not available yet.' };

export default async function Products() {
  const legal = await getLegalLinks();
  return <PublicShell legal={legal}>
    <header className="products-heading"><p className="eyebrow">Products</p><h1>What AccessLobby offers</h1>
      <p className="reading-lede">Seven product families, one account. Each one says what you can use today and what is not available yet.</p></header>
    <div className="product-sections">{productFamilies.map(family =>
      <section key={family.slug} id={family.slug} aria-labelledby={`${family.slug}-title`}>
        <div className="product-intro">
          <h2 id={`${family.slug}-title`}>{family.name}</h2>
          <ProductStateBadge state={family.state} />
          <p>{family.summary}</p><p className="product-audience">{family.audience}</p>
          {family.action && <Link className="text-link" href={family.action.href}>{family.action.label} →</Link>}
        </div>
        <div className="product-detail">
          {family.now.length > 0 && <div><h3>What you can do now</h3><ul className="check-list">{family.now.map(item => <li key={item}>{item}</li>)}</ul></div>}
          {family.later.length > 0 && <div><h3>Not available yet</h3><ul className="product-later">{family.later.map(item => <li key={item}>{item}</li>)}</ul></div>}
        </div>
      </section>)}</div>
  </PublicShell>;
}
