'use client';

import { useState } from 'react';

export function InvitationShareLink({ href }: { href: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return <div className="context-actions">
    <a className="text-link" href={href}>Invitation link</a>
    <button className="button button-secondary button-compact" type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(href); setState('copied'); } catch { setState('failed'); }
    }}>Copy link</button>
    <span role="status">{state === 'copied' ? 'Link copied.' : state === 'failed' ? 'Copy unavailable. Copy the invitation link above.' : ''}</span>
  </div>;
}
