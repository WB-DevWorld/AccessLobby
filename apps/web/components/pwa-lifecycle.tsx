'use client';

import { useEffect, useRef, useState } from 'react';
import { beforeUpdateEvent, updateStep, type BeforeUpdate } from '@/lib/pwa-update-policy';

const UPDATE_INTERVAL_MS = 30 * 60 * 1000;
const CHECK_THROTTLE_MS = 60 * 1000;
const LATER_MS = 60 * 60 * 1000;
const REPLY_MS = 2000;

/** One question to a worker. No answer in time is an answer too: undefined. */
function ask(worker: ServiceWorker, type: string) {
  return new Promise<unknown>(resolve => {
    const { port1, port2 } = new MessageChannel();
    const finish = (value?: unknown) => { window.clearTimeout(timer); port1.close(); resolve(value); };
    const timer = window.setTimeout(finish, REPLY_MS);
    port1.onmessage = event => finish(event.data);
    try { worker.postMessage({ type, protocol: 2 }, [port2]); } catch { finish(); }
  });
}

/** UPD-001. Finds a newer release and lets the person take it on the page they are on. */
export function PwaLifecycle({ build }: { build: string }) {
  // The release of the scripts that run here, also if a later render comes from a newer server.
  const pageBuild = useRef(build).current;
  const [ready, setReady] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [message, setMessage] = useState('');
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const lastCheck = useRef(0);
  const touched = useRef(new Set<HTMLFormElement>());

  useEffect(() => {
    const touch = (event: Event) => {
      const form = event.target instanceof Element ? event.target.closest('form') : null;
      // A search changes nothing. A submission that was stopped, for a question or a check, is not under way.
      if (form && form.method !== 'get' && !(event.type === 'submit' && event.defaultPrevented)) touched.current.add(form);
    };
    const events = ['input', 'change', 'submit'];
    for (const name of events) window.addEventListener(name, touch);
    return () => { for (const name of events) window.removeEventListener(name, touch); };
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    let cancelled = false, registering = false, turn = 0;
    /** Compares this page with the newest worker. A newer one still being fetched is judged once it is installed. */
    const assess = async () => {
      const current = registration.current, waiting = current?.waiting;
      const worker = current?.installing ? null : waiting ?? current?.active;
      if (cancelled || !worker) return;
      const mine = ++turn, step = updateStep(pageBuild, await ask(worker, 'ACCESSLOBBY_BUILD'), Boolean(waiting));
      if (cancelled || mine !== turn) return;
      setReady(step === 'offer');
      if (step === 'quiet') void ask(worker, 'ACCESSLOBBY_ACTIVATE');
    };
    const check = async (force = false) => {
      if (cancelled || registering) return;
      const observedAt = Date.now();
      const elapsed = observedAt - lastCheck.current;
      if (!force && elapsed >= 0 && elapsed < CHECK_THROTTLE_MS) return;
      // Clock correction after sleep must not suppress checks until the old
      // wall time returns. Resume ordinary throttling from this observation.
      lastCheck.current = observedAt;
      try {
        if (!registration.current) {
          registering = true;
          try {
            const registered = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
            if (cancelled) return;
            registration.current = registered;
            registered.addEventListener('updatefound', () => {
              const installing = registered.installing;
              installing?.addEventListener('statechange', () => { if (installing.state === 'installed') void assess(); });
            });
          } finally { registering = false; }
        }
        await registration.current.update();
        await assess();
      } catch { /* The page keeps working; the next check tries again. */ }
    };
    const onResume = () => { if (!document.hidden) void check(); };
    const onFocus = () => { void check(); };
    const onReconnect = () => { void check(!registration.current); };
    const onControllerChange = () => { void assess(); };
    const timer = window.setInterval(() => void check(), UPDATE_INTERVAL_MS);
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onReconnect);
    void check(true);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onReconnect);
    };
  }, [pageBuild]);

  useEffect(() => {
    if (!deferred) return;
    const timer = window.setTimeout(() => setDeferred(false), LATER_MS);
    return () => window.clearTimeout(timer);
  }, [deferred]);

  async function update() {
    setUpdating(true); setMessage('');
    const stop = (text: string) => { setUpdating(false); setMessage(text); };
    // While a release is being installed, a reload would replace this page with an error.
    try { if (!(await fetch('/sw.js', { cache: 'no-store' })).ok) throw new Error('unavailable'); }
    catch { return stop('AccessLobby cannot be reached right now. Try again in a minute.'); }
    const waiting = registration.current?.waiting;
    if (waiting) await ask(waiting, 'ACCESSLOBBY_ACTIVATE');
    const open = [...touched.current].filter(form => form.isConnected).length;
    const event: BeforeUpdate = new CustomEvent(beforeUpdateEvent, { cancelable: true, detail: { kept: 0 } });
    // Only one form can be carried over the reload.
    if (open > 1 || !window.dispatchEvent(event) || open !== event.detail.kept) {
      return stop('Something on this page is not saved. Save it or leave the page first, then update.');
    }
    window.location.reload();
  }

  if (!ready || deferred) return null;
  return <aside className="pwa-update" role="status" aria-live="polite">
    <strong>Update ready</strong>
    <span>{message || 'A newer version of AccessLobby is available. You stay signed in.'}</span>
    <button type="button" onClick={() => void update()} disabled={updating}>{updating ? 'Updating…' : 'Update now'}</button>
    <button type="button" onClick={() => setDeferred(true)} disabled={updating}>Later</button>
  </aside>;
}
