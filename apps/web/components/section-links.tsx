'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

/** How long a page may take to bring the section a link names. */
const PATIENCE_MS = 15_000;
/** Parts above the section can still arrive and push it down. */
const SETTLE_MS = 1_500;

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
    let settle = 0;
    const place = () => {
      const section = document.getElementById(id);
      if (!section?.getClientRects().length) return;
      section.scrollIntoView({ behavior: 'instant', block: 'start' });
      settle ||= window.setTimeout(stop, SETTLE_MS);
    };
    const observer = new MutationObserver(place), resized = new ResizeObserver(place);
    const moved = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    function stop() {
      observer.disconnect(); resized.disconnect();
      window.clearTimeout(settle); window.clearTimeout(patience);
      for (const name of moved) window.removeEventListener(name, stop);
    }
    const patience = window.setTimeout(stop, PATIENCE_MS);
    for (const name of moved) window.addEventListener(name, stop, { passive: true });
    observer.observe(document.body, { childList: true, subtree: true });
    resized.observe(document.body);
    place();
    return stop;
  }, [pathname]);
  return null;
}
