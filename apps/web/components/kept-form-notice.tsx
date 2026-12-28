'use client';

import { useEffect } from 'react';
import { keptFormRefused } from '@/lib/kept-form';

/** JRN-001. On the page that says a change was not saved: what was typed may be put back after sign-in. */
export function KeptFormNotice() {
  useEffect(keptFormRefused, []);
  return null;
}
