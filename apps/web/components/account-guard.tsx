'use client';

import { useEffect, useRef } from 'react';
import { keepFormsFor } from '@/lib/kept-form';

const STORAGE_KEY = 'accesslobby-account';

/** ACC-001. A page still open for one account must not act for another after a
 * switch in a second tab. The handle is this browser's own label, not an ID. */
export function AccountGuard({ handle }: { handle: string | null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!handle) return;
    keepFormsFor(handle);
    const check = (value: string | null) => {
      if (value && value !== handle && !dialog.current?.open) dialog.current?.showModal();
    };
    const stored = () => { try { return window.localStorage.getItem(STORAGE_KEY); } catch { return null; } };
    const changed = (event: StorageEvent) => { if (event.key === STORAGE_KEY) check(event.newValue); };
    // The browser's Back button can show a kept copy of a page from before the switch.
    const shown = (event: PageTransitionEvent) => { if (event.persisted) check(stored()); };
    try { window.localStorage.setItem(STORAGE_KEY, handle); } catch { /* Without storage, each page still asks the server who is signed in. */ }
    window.addEventListener('storage', changed); window.addEventListener('pageshow', shown);
    return () => { window.removeEventListener('storage', changed); window.removeEventListener('pageshow', shown); };
  }, [handle]);
  return <dialog ref={dialog} className="confirmation-dialog" aria-labelledby="account-changed" aria-describedby="account-changed-text" onCancel={event => event.preventDefault()}>
    <h2 id="account-changed">You switched account</h2>
    <p id="account-changed-text">Another tab in this browser now uses a different AccessLobby account. This page belongs to the earlier one.</p>
    <div className="decision-actions"><a className="button button-primary" href="/account">Continue with the current account</a></div>
  </dialog>;
}
