'use client';
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { signInActionHref } from '@/lib/sign-in-actions';

/**
 * Modal reminder after a sign-in with two-step sign-in off (ADR 035).
 * Built on what raised sign-up in Facebook's 2FA experiments (USENIX Security
 * 2021): the person's name, a plain account of how it protects them, a
 * blocking prompt, a short "turn on" call to action next to a quieter
 * "remind me later". Every choice leaves the dialog: a set-up link opens the
 * sign-in service and returns to Security, so nothing changes behind an
 * open dialog. Escape closes it for this page only.
 */
export function TwoStepDialog({ returnTo, name }: { returnTo: string; name: string | null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const page = usePathname();
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className="two-step-dialog" aria-labelledby="two-step-title" aria-describedby="two-step-description">
    <div className="two-step-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="m12 3 7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3Z" /><path d="m4 4 16 16" /></svg>
    </div>
    <p className="two-step-status"><span className="two-step-dot" aria-hidden="true" />Two-step sign-in is off</p>
    <h2 id="two-step-title">{name ? `${name}, protect your account` : 'Protect your account'}</h2>
    <div id="two-step-description">
      <p>Right now your password is the only thing keeping others out. Turn on two-step sign-in and a stolen password is no longer enough.</p>
      <ul className="two-step-points">
        <li>When you sign in, you also confirm it is you with your phone or a security key.</li>
        <li>It protects every app you use with AccessLobby.</li>
      </ul>
    </div>
    {/* Document navigation: an OIDC start is never prefetched by the client router. */}
    <a className="button button-primary two-step-primary" href={signInActionHref('add-authenticator-app')} autoFocus aria-describedby="two-step-primary-hint">Turn on two-step sign-in</a>
    <p className="two-step-hint" id="two-step-primary-hint">Uses a free authenticator app on your phone. Takes about 2 minutes.</p>
    <a className="button button-secondary two-step-other" href={signInActionHref('add-security-key')}>Use a security key instead</a>
    <form method="post" action="/two-step/later" className="two-step-later">
      {/* The page the person is on. `returnTo` is the start of its section, for a page the route does not know. */}
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <button className="button button-quiet" type="submit">Remind me later</button>
    </form>
    <a className="text-link two-step-learn" href="/two-step">How two-step sign-in works</a>
  </dialog>;
}
