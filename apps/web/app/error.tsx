'use client';
import Link from 'next/link';
import { PublicShell } from '@/components/public-shell';
export default function PageError({ error, reset }: { error: Error; reset: () => void }) {
  // Part of the page came from an earlier release and is gone: only a full load brings the new one.
  const retry = () => { if (error.name === 'ChunkLoadError') location.reload(); else reset(); };
  return <PublicShell><section className="reading-page" role="alert"><p className="eyebrow">Something went wrong</p><h1>This page could not be loaded.</h1><p>Try again. Check the result before repeating an account change.</p><div className="hero-actions"><button className="button button-primary" type="button" onClick={retry}>Try again</button><Link className="button button-secondary" href="/">Return home</Link></div></section></PublicShell>;
}
