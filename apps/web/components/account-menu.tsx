'use client';

import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';

export function AccountMenu({ mobile = false, operatorLink }: { mobile?: boolean; operatorLink?: ReactNode }) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !details.current?.contains(event.target) && details.current) details.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && details.current?.open) {
        details.current.open = false;
        details.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', escape); };
  }, []);
  return <details ref={details} className={`account-menu ${mobile ? 'mobile-more' : ''}`}>
    <summary><span aria-hidden="true">{mobile ? '•••' : '☰'}</span><span>{mobile ? 'More' : 'Account'}</span></summary>
    <nav className="account-menu-panel" aria-label={mobile ? 'More account sections' : 'Account options'} onClick={event => {
      if (event.target instanceof Element && event.target.closest('a') && details.current) details.current.open = false;
    }}>
      <Link prefetch={false} href="/contexts">Personal & organizations</Link>
      <Link prefetch={false} href="/identity/responsibilities">My responsibilities</Link>
      <Link prefetch={false} href="/security">Security</Link>
      <Link prefetch={false} href="/apps/connected">Connected apps</Link>
      <Link prefetch={false} href="/apps/access">My app access</Link>
      <Link prefetch={false} href="/recovery">Recovery & help</Link>
      <Link prefetch={false} href="/apps/manage">Developer tools</Link>
      {operatorLink}
      <Link prefetch={false} href="/products">Products</Link>
      <Link prefetch={false} href="/help">Help</Link>
      <Link prefetch={false} href="/help#display">Display and data use</Link>
      <Link prefetch={false} href="/privacy">Privacy information</Link>
      <a href="/auth/login?intent=switch">Sign in as another person</a>
      <Link prefetch={false} className="menu-sign-out" href="/sign-out">Sign out</Link>
    </nav>
  </details>;
}
