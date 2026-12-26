'use client';

import { useEffect } from 'react';
import { speedPage, type SpeedMetric, type Visit } from '@/lib/page-speed';

// One document, one visit: moving between pages without a full load adds to the first page.
let started = false;

/** Reads the browser's own timings. The usual library for this adds more to every first visit than the page weight budget allows. */
function measure() {
  const seen: Partial<Record<SpeedMetric, number>> = {}, readers: { observer: PerformanceObserver; read: (list: PerformanceEntry[]) => void }[] = [];
  const watch = <Entry extends PerformanceEntry>(type: string, each: (entry: Entry) => void, options: object = {}) => {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return false;
    const read = (list: PerformanceEntry[]) => list.forEach(entry => each(entry as Entry)), observer = new PerformanceObserver(list => read(list.getEntries()));
    observer.observe({ type, buffered: true, ...options }); readers.push({ observer, read });
    return true;
  };
  // The largest thing on the page was drawn. The browser stops reporting this at the first tap or key.
  watch('largest-contentful-paint', entry => { seen.load = Math.round(entry.startTime); });
  // The slowest answer to a tap or a key.
  watch<PerformanceEntry & { interactionId?: number }>('event', entry => { if (entry.interactionId) seen.reply = Math.max(seen.reply ?? 0, Math.round(entry.duration)); }, { durationThreshold: 16 });
  // The worst burst of movement: at most a second between two jumps, at most five seconds in all.
  let burst = 0, first = 0, last = 0;
  if (watch<PerformanceEntry & { value: number; hadRecentInput: boolean }>('layout-shift', entry => {
    if (entry.hadRecentInput) return;
    if (entry.startTime - last > 1000 || entry.startTime - first > 5000) { burst = 0; first = entry.startTime; }
    burst += entry.value; last = entry.startTime; seen.shift = Math.max(seen.shift ?? 0, Math.round(burst * 1000));
  })) seen.shift = 0;
  return () => { for (const { observer, read } of readers) { read(observer.takeRecords()); observer.disconnect(); } return seen; };
}

/** SPD-001. Sends three numbers when the page is left. No cookie, no ID, no full address; not at all when the browser asks not to be followed. */
export function PageSpeed() {
  useEffect(() => {
    const browser = navigator as Navigator & { globalPrivacyControl?: boolean };
    // A page opened behind another one says nothing about how fast it was.
    if (started || browser.globalPrivacyControl || browser.doNotTrack === '1' || !browser.sendBeacon || typeof PerformanceObserver === 'undefined' || document.visibilityState === 'hidden') return;
    started = true;
    const page = speedPage(location.pathname), finish = measure();
    const send = () => {
      if (document.visibilityState !== 'hidden') return;
      removeEventListener('visibilitychange', send);
      const seen = finish();
      if (seen.load === undefined) return;
      const visit: Visit = { page, device: matchMedia('(max-width: 760px)').matches ? 'phone' : 'computer', ...seen };
      navigator.sendBeacon('/speed', new Blob([JSON.stringify(visit)], { type: 'application/json' }));
    };
    addEventListener('visibilitychange', send);
  }, []);
  return null;
}
