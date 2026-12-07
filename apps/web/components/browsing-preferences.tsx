'use client';

import Link from 'next/link';
import { createContext, useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react';

type Mode = 'system' | 'lightweight' | 'standard';
const storageKey = 'accesslobby-browsing-mode';
function readMode(value: string | null): Mode {
  return value === 'lightweight' || value === 'standard' ? value : 'system';
}
type DataPreference = EventTarget & { saveData?: boolean };

const BrowsingContext = createContext({
  mode: 'system' as Mode,
  ready: false,
  allowPublicPrefetch: false,
  choose: (_next: Mode) => {},
});

export function BrowsingPreferences({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>('system');
  const [ready, setReady] = useState(false);
  const [saveData, setSaveData] = useState(false);
  useEffect(() => {
    try { setMode(readMode(window.localStorage.getItem(storageKey))); }
    catch { /* Local choices still work for this visit. */ }
    const connection = (navigator as Navigator & { connection?: DataPreference }).connection;
    const onConnectionChange = () => setSaveData(connection?.saveData === true);
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) {
        try {
          if (event.storageArea === window.localStorage) setMode(readMode(window.localStorage.getItem(storageKey)));
        } catch { /* Keep this tab's current choice if persistence is denied. */ }
      }
    };
    onConnectionChange();
    setReady(true);
    connection?.addEventListener?.('change', onConnectionChange);
    window.addEventListener('storage', onStorage);
    return () => {
      connection?.removeEventListener?.('change', onConnectionChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const lightweight = mode === 'lightweight' || (mode === 'system' && saveData);
  useEffect(() => {
    if (lightweight) document.documentElement.dataset.browsing = 'lightweight';
    else delete document.documentElement.dataset.browsing;
  }, [lightweight]);
  function choose(next: Mode) {
    setMode(next);
    try {
      if (next === 'system') window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, next);
    } catch { /* The selection remains active across client navigation. */ }
  }
  return <BrowsingContext.Provider value={{ mode, ready, allowPublicPrefetch: ready && !lightweight, choose }}>
    {children}
  </BrowsingContext.Provider>;
}

// Only public help and information routes may preload. All destinations still navigate on demand.
export function PublicNavigationLink({ href, ...props }: Omit<ComponentProps<typeof Link>, 'prefetch'>) {
  const { allowPublicPrefetch } = useContext(BrowsingContext);
  const path = typeof href === 'string' ? href.split('#')[0] : '';
  const optionalPrefetch = path === '/help' || path === '/privacy';
  return <Link {...props} href={href} prefetch={optionalPrefetch && allowPublicPrefetch ? null : false} />;
}

export function BrowsingModeControl() {
  const { mode, ready, choose } = useContext(BrowsingContext);
  return <div className="browsing-mode">
    <label htmlFor="browsing-mode">Browsing mode</label>
    <select id="browsing-mode" value={mode} disabled={!ready} aria-describedby="browsing-mode-help"
      onChange={event => choose(readMode(event.currentTarget.value))}>
      <option value="system">Use my browser’s data preference</option>
      <option value="lightweight">Lightweight</option>
      <option value="standard">Standard</option>
    </select>
    <p id="browsing-mode-help">Lightweight loads help links when you open them and reduces visual effects. Your choice applies to this browser. You can change it anytime.</p>
  </div>;
}
