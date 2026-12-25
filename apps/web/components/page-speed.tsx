'use client';

import { useEffect } from 'react';
import { useReportWebVitals } from 'next/web-vitals';
import { speedPage, type SpeedMetric, type Visit } from '@/lib/page-speed';

// One document, one visit: moving between pages without a full load adds to the first page.
const names: Record<string, SpeedMetric> = { LCP: 'load', INP: 'reply', CLS: 'shift' };
const seen: Partial<Record<SpeedMetric, number>> = {};
let landed: string | null = null, sent = false;
const note = (metric: { name: string; value: number }) => {
  const name = names[metric.name];
  if (name) seen[name] = Math.round(name === 'shift' ? metric.value * 1000 : metric.value);
};

function send() {
  if (sent || document.visibilityState !== 'hidden' || !landed || !Object.keys(seen).length) return;
  sent = true;
  const visit: Visit = { page: speedPage(landed), device: matchMedia('(max-width: 760px)').matches ? 'phone' : 'computer', ...seen };
  navigator.sendBeacon('/speed', new Blob([JSON.stringify(visit)], { type: 'application/json' }));
}

/** SPD-001. Sends three numbers when the page is left. No cookie, no ID, no full address; not at all when the browser asks not to be followed. */
export function PageSpeed() {
  useReportWebVitals(note);
  useEffect(() => {
    const browser = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (browser.globalPrivacyControl || browser.doNotTrack === '1' || !browser.sendBeacon) return;
    landed ??= location.pathname;
    // On the window, so the measurements that also finish at this moment come first.
    addEventListener('visibilitychange', send);
    return () => removeEventListener('visibilitychange', send);
  }, []);
  return null;
}
