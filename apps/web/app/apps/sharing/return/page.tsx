import { notFound } from 'next/navigation';
import { PublicShell } from '@/components/public-shell';
import { outsideAppsEnabled, outsideSignInUrl } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Back to the app', robots: { index: false, follow: false } };

/** A page, not a redirect: the browser forbids a form's answer to continue to another company's site. It shows nothing about the person. */
export default async function ReturnPage({ searchParams }: { searchParams: Promise<{ continue?: string | string[] }> }) {
  const target = outsideAppsEnabled() ? outsideSignInUrl((await searchParams).continue) : null;
  if (!target) notFound();
  return <PublicShell><meta httpEquiv="refresh" content={`0;url=${target}`} />
    <h1>Your answer is saved</h1><p>Taking you back to finish signing in.</p><a className="button button-primary" href={target}>Continue</a>
  </PublicShell>;
}
