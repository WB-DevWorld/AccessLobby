'use client';
import { useEffect, useRef } from 'react';
import { twoStepSetupHref } from '@/lib/two-step-links';

/** Modal reminder after a sign-in with two-step sign-in off. Escape or
 * "Not now" closes it for this page only; "Remind me later" hides it for 7 days. */
export function TwoStepDialog({ returnTo }: { returnTo: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className="two-step-dialog" aria-labelledby="two-step-title" aria-describedby="two-step-description">
    <div className="two-step-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="m12 3 7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3Z" /><path d="m4 4 16 16" /></svg>
    </div>
    <p className="two-step-status"><span className="two-step-dot" aria-hidden="true" />Two-step sign-in is off</p>
    <h2 id="two-step-title">Keep your account secure</h2>
    <p id="two-step-description">AccessLobby strongly recommends turning it on. After your password, you also enter a code from an authenticator app on your phone. That makes it much harder for someone else to get into your account and every app you use with it.</p>
    {/* Document navigation: an OIDC start is never prefetched by the client router. */}
    <a className="button button-primary two-step-primary" href={twoStepSetupHref} autoFocus>Set up authenticator app</a>
    <a className="button button-secondary two-step-other" href="/security#sign-in-methods">Use a different method</a>
    <form method="post" action="/two-step/later" className="two-step-later">
      <input type="hidden" name="returnTo" value={returnTo} />
      <button className="button button-quiet" type="submit">Remind me later</button>
    </form>
    <a className="text-link two-step-learn" href="/two-step">What is two-step sign-in?</a>
  </dialog>;
}
