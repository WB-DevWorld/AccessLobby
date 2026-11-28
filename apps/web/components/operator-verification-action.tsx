'use client';

import { usePathname } from 'next/navigation';
import { operatorVerificationHref } from '@/lib/auth-return';

export function OperatorVerificationAction() {
  // Canonical allowlisting also strips filters and refuses action/export paths.
  const pathname = usePathname();
  // OIDC starts with a document navigation. A router RSC fetch can otherwise
  // follow the cross-origin redirect, then retry as a second document request.
  return <a className="button button-primary" href={operatorVerificationHref(pathname)}>Verify access</a>;
}
