'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

/**
 * A link to a part of a page ("/identity#your-data") jumps once, as soon as the page starts to show.
 * Where a placeholder comes first, that part does not exist yet and people land at the top. This waits for the part,
 * keeps it in place while the rest of the page arrives, and lets go the moment the person moves the page.
 */
export function SectionLinks() {
  const pathname = usePathname(), restored = useRef(false), first = useRef(true);
  useEffect(() => {
    // Back and forward return to where the person was, not to the section.
    const back = () => { restored.current = true; };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  useEffect(() => {
    const opened = first.current, returned = restored.current;
    first.current = false; restored.current = false;
    if (returned || window.location.hash.length < 2) return;
    if (opened && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type !== 'navigate') return;
    let id: string;
    try { id = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
    // Fetched only for such a link, so that every other visit stays light.
    let left = false, stop: (() => void) | undefined;
    // Whoever scrolls before it has arrived is not moved.
    const moved = ['wheel', 'touchstart', 'keydown'], leave = () => { left = true; };
    for (const name of moved) window.addEventListener(name, leave, { once: true, passive: true });
    void import('@/lib/section-place').then(({ placeSection }) => { if (!left) stop = placeSection(id); }, () => { /* The browser's own jump stays. */ });
    return () => { leave(); stop?.(); for (const name of moved) window.removeEventListener(name, leave); };
  }, [pathname]);
  return null;
}
