import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { cache, Suspense } from 'react';
import { StructuredData } from '@/components/structured-data';
import { LegalLink, PublicShell } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { getDirectory } from '@/lib/directory';
import { HomeNotice } from '@/components/home-notice';
import { getCurrentIdentity } from '@/lib/current-identity';
import { isRegistrationOpen } from '@/lib/registration';

export const metadata = { title: 'One account for your apps', description: 'Sign in to every app that works with AccessLobby with one account and one password.' };
const landingIdentity = cache(getCurrentIdentity);
async function EntryActions({ compact = false }: { compact?: boolean }) {
  const identity = await landingIdentity();
  if (identity.state === 'ready') return <Link className="button button-primary" href="/account">Open your account <span aria-hidden="true">↗</span></Link>;
  if (!compact && await isRegistrationOpen()) return <><a className="button button-primary" href="/auth/login?intent=register">Create account</a>
    <a className="text-link" href="/auth/login">I have an account</a></>;
  return <a className={`button button-primary ${compact ? 'button-compact' : ''}`} href="/auth/login">Sign in <span aria-hidden="true">→</span></a>;
}

/** Real apps, by name: only those whose owners chose the public directory. Nothing when there are none to name. */
async function WorksWith() {
  // Read as nobody and without the page-view mark: opening the home page is not a visit to the directory.
  const directory = await getDirectory({ q: '', kind: 'apps', category: null, after: null }, async () => null);
  const apps = directory && directory !== 'sign_in' ? directory.applications?.items ?? [] : [];
  if (!apps.length) return null;
  return <p className="works-with"><span>Works with</span> {apps.slice(0, 4).map(app => <strong key={app.name}>{app.name}</strong>)} <Link className="text-link" href="/directory">See the directory →</Link></p>;
}

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string | string[]; notice?: string | string[]; returnTo?: string | string[] }> }) {
  const query = await searchParams;
  const registrationOpen = await isRegistrationOpen();
  const legal = await getLegalLinks();
  return <PublicShell legal={legal} action={<Suspense fallback={<a className="button button-primary button-compact" href="/auth/login">Sign in</a>}><EntryActions compact /></Suspense>}>
    <StructuredData />
    <HomeNotice error={query.error} notice={query.notice} returnTo={query.returnTo} />
    <section className="public-hero">
      <div className="hero-copy">
        <p className="eyebrow"><span className="eyebrow-dot" aria-hidden="true" /> Welcome to AccessLobby</p>
        <h1>One account for your apps.</h1>
        <p className="hero-lede">Sign in to every app that works with AccessLobby with one email address and one password.</p>
        <div className="hero-actions"><Suspense fallback={<a className="button button-primary" href="/auth/login">Sign in →</a>}><EntryActions /></Suspense></div>
        {!registrationOpen && <p className="hero-note">New accounts are not open right now.</p>}
        <Suspense fallback={null}><WorksWith /></Suspense>
        <p className="hero-note legal-note">Before you sign in or create an account, read our <LegalLink document="terms" legal={legal} /> and <LegalLink document="privacy" legal={legal} />.</p>
      </div>
      <div className="product-illustration" role="img" aria-label="Illustration: one AccessLobby identity connects to supported apps, each with its own account and permissions.">
        <div className="illustration-caption">ONE IDENTITY <span>Illustration</span></div>
        <div className="illustration-identity"><span className="illustration-avatar">A</span><div><strong>Your AccessLobby identity</strong><small>Across supported apps</small></div><span className="illustration-check" aria-hidden="true">↗</span></div>
        <div className="illustration-connector" aria-hidden="true" />
        <div className="illustration-apps">{['Your workspace', 'Your files', 'Your services'].map((name, index) => <div key={name}><span className={`illustration-app-icon illustration-icon-${index}`}>{['◈', '▤', '▦'][index]}</span><strong>{name}</strong><small>Supported apps</small></div>)}</div>
        <p>Shared sign-in. Each app keeps its own permissions.</p>
      </div>
    </section>
    <section className="benefit-grid" aria-label="Why AccessLobby">
      <article><span className="benefit-icon" aria-hidden="true">↗</span><h2>Easier access</h2><p>Use the same sign-in across supported apps.</p></article>
      <article><span className="benefit-icon" aria-hidden="true">◈</span><h2>An identity that lasts</h2><p>Keep your ID when your email changes.</p></article>
      <article><span className="benefit-icon" aria-hidden="true">✓</span><h2>Clear account choices</h2><p>Choose personal or organization use and how to sign out.</p></article>
    </section>
    <section className="how-section" id="how-it-works" aria-labelledby="how-title">
      <div><p className="eyebrow">How it works</p><h2 id="how-title">Sign in.<br />Get to your app.</h2></div>
      <ol className="how-steps"><li><span>01</span><div><h3>Open your app</h3><p>Choose AccessLobby sign-in.</p></div></li><li><span>02</span><div><h3>Sign in</h3><p>Use your AccessLobby account.</p></div></li><li><span>03</span><div><h3>Continue</h3><p>Return to your app and its account.</p></div></li></ol>
    </section>
    <section className="audience-strip" aria-label="Choose your next step"><div><h2>Running a business?</h2><p>One login for your team, and one place to end it.</p><Link className="text-link" href="/business">See AccessLobby for businesses →</Link></div><div><h2>Connecting an app?</h2><p>Register it, verify its domain and request review.</p><Link className="text-link" href="/apps/manage">Open developer tools →</Link></div></section>
    <section className="faq-section" aria-labelledby="faq-title"><div><p className="eyebrow">Good to know</p><h2 id="faq-title">A few clear answers.</h2><Link className="text-link" href="/help">More help →</Link></div><div className="faq-list">
      <details><summary>Which apps can I use?</summary><p>Your signed-in Apps page shows active registered apps available to you. An app still checks its own permissions.</p></details>
      <details><summary>Can I connect an existing app account?</summary><p>Where the app supports linking, you must prove control of both accounts. Matching email addresses alone never joins accounts.</p></details>
      <details><summary>What happens when I sign out?</summary><p>Choose this app only or AccessLobby and supported apps in this browser. Independent app sessions may take time to end.</p></details>
    </div></section>
  </PublicShell>;
}
