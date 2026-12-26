import { StructuredData } from '@/components/structured-data';
import { Suspense } from 'react';
import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { ProductFamilyList } from '@/components/product-families';
import { PublicShell, SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { isRegistrationOpen } from '@/lib/registration';

export const metadata = { title: 'For businesses', description: 'One login for your team’s apps, and one place to end access when someone leaves.' };

async function Start() {
  return await isRegistrationOpen()
    ? <a className="button button-primary" href="/auth/login?intent=register">Create account</a>
    : <a className="button button-primary" href="/auth/login">Sign in</a>;
}

export default async function Business() {
  const legal = await getLegalLinks();
  return <PublicShell legal={legal}>
    <StructuredData />
    <header className="products-heading"><p className="eyebrow">For businesses</p><h1>One login for your team. One place to end it.</h1>
      <p className="reading-lede">Give each person the apps they need. When someone leaves, remove them once instead of app by app.</p>
      <div className="hero-actions"><Suspense fallback={null}><Start /></Suspense></div>
    </header>
    <section className="benefit-grid" aria-label="What a business can do today">
      <article><span className="benefit-icon" aria-hidden="true">+</span><h2>Someone joins</h2><p>Invite them by email and give them apps by job or team.</p></article>
      <article><span className="benefit-icon" aria-hidden="true">✓</span><h2>You stay in control</h2><p>See who has which app, set end dates and review access regularly.</p></article>
      <article><span className="benefit-icon" aria-hidden="true">−</span><h2>Someone leaves</h2><p>Remove them from the organization and the access it gave ends with it.</p></article>
    </section>
    <section className="how-section" aria-labelledby="business-start">
      <div><p className="eyebrow">How to start</p><h2 id="business-start">Three steps.</h2></div>
      <ol className="how-steps">
        <li><span>01</span><div><h3>Create your organization</h3><p>Sign in, then add your company’s name.</p></div></li>
        <li><span>02</span><div><h3>Connect your apps</h3><p>WordPress has a plugin (beta). Other web apps have a developer guide. AccessLobby reviews each app first.</p><Link className="text-link" href="/developers">Read the developer guide →</Link></div></li>
        <li><span>03</span><div><h3>Invite your team</h3><p>They sign in with one account and see the apps you gave them.</p></div></li>
      </ol>
    </section>
    <section className="audience-strip" aria-label="Before you decide">
      <div><h2>How is it protected?</h2><p>What is in place, and what is not yet.</p><Link className="text-link" href="/trust">Read Privacy and trust →</Link></div>
      <div><h2>Have a question?</h2><p><SupportContact legal={legal} fallback={<>See the help page for ways to reach us.</>} /></p><Link className="text-link" href="/help">Get help →</Link></div>
    </section>
    <section className="products-section" aria-labelledby="products-title">
      <div><p className="eyebrow">Products</p><h2 id="products-title">Everything AccessLobby offers.</h2><p>Some parts are ready and some are not. Each one says which.</p><Link className="text-link" href="/products">See what works today →</Link></div>
      <ProductFamilyList />
    </section>
  </PublicShell>;
}
